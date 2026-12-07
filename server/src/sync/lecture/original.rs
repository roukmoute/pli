use crate::sync::imap::{COMMAND_TIMEOUT, Refus};
use async_imap::imap_proto::{AttributeValue, MessageSection, Response, SectionPath, Status};
use axum::body::{Body, Bytes};
use futures_util::{StreamExt, stream};
use std::{
    io,
    pin::Pin,
    task::{Context, Poll},
};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, BufReader, ReadBuf};
use tokio::time::timeout;

use super::{Lecteur, attributs, command};
use crate::{Error, admin::ImapSession, lecture::Cle};

pub(super) const TRANCHE: u32 = 64 * 1024;

// Le lecteur garde d’une tranche à l’autre les réponses non sollicitées déjà reçues.
pub(super) struct Connexion(pub ImapSession);
impl AsyncRead for Connexion {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        Pin::new(self.get_mut().0.as_mut()).poll_read(cx, buf)
    }
}

async fn ligne(liaison: &mut BufReader<Connexion>) -> Result<Vec<u8>, Error> {
    let mut ligne = Vec::new();
    liaison
        .take(16 * 1024)
        .read_until(b'\n', &mut ligne)
        .await?;
    if !ligne.ends_with(b"\r\n") {
        return Err("Ligne IMAP interrompue ou trop longue.".into());
    }
    Ok(ligne)
}

// Certains serveurs omettent l’espace entre <position> et le littéral. On ne
// normalise que son annonce, puis on lit exactement les octets promis.
async fn reponse(liaison: &mut BufReader<Connexion>) -> Result<Vec<u8>, Error> {
    let mut cadre = ligne(liaison).await?;
    if let Some(annonce) = cadre.strip_suffix(b"}\r\n") {
        let ouverture = annonce
            .iter()
            .rposition(|&c| c == b'{')
            .ok_or("Littéral IMAP invalide.")?;
        let taille: usize = std::str::from_utf8(&annonce[ouverture + 1..])?.parse()?;
        if taille > TRANCHE as usize {
            return Err("Littéral supérieur à la tranche demandée.".into());
        }
        if annonce[..ouverture].ends_with(b">") {
            cadre.insert(ouverture, b' ');
        }
        let debut = cadre.len();
        cadre.resize(debut + taille, 0);
        liaison.read_exact(&mut cadre[debut..]).await?;
        cadre.extend(ligne(liaison).await?);
    }
    Ok(cadre)
}

impl Lecteur {
    pub(crate) async fn entetes(
        &self,
        compte: i64,
        cle: Cle,
        chemin: &str,
    ) -> Result<Option<Vec<u8>>, Error> {
        let mut session = self.session(compte, cle.generation, chemin, false).await?;
        let mut entetes = None;
        command(
            &mut session,
            &format!("UID FETCH {} (UID BODY.PEEK[HEADER])", cle.uid),
            |r| {
                if let Some(attributs) = attributs(r, cle.uid) {
                    for a in attributs {
                        if let AttributeValue::BodySection {
                            section: Some(SectionPath::Full(MessageSection::Header)),
                            index: None,
                            data: Some(octets),
                        } = a
                        {
                            entetes = Some(octets.to_vec());
                        }
                    }
                }
                Ok(())
            },
        )
        .await?;
        Ok(entetes)
    }

    /// La première tranche confirme l’existence et la taille avant l’envoi des en-têtes HTTP.
    pub(crate) async fn original(
        &self,
        compte: i64,
        cle: Cle,
        chemin: &str,
    ) -> Result<Option<(u32, Body)>, Error> {
        let session = self.session(compte, cle.generation, chemin, false).await?;
        let mut session = BufReader::new(Connexion(session));
        let Some((taille, debut)) = tranche(&mut session, cle.uid, 0).await? else {
            return Ok(None);
        };
        let position = debut.len() as u32;
        let suite = stream::try_unfold(
            (session, position),
            move |(mut session, position)| async move {
                if position == taille {
                    return Ok(None);
                }
                let (total, octets) = tranche(&mut session, cle.uid, position)
                    .await?
                    .ok_or("Message disparu pendant le téléchargement.")?;
                if total != taille {
                    return Err(Error::from("Taille du message modifiée."));
                }
                let suivant = position + octets.len() as u32;
                Ok(Some((octets, (session, suivant))))
            },
        );
        Ok(Some((
            taille,
            Body::from_stream(stream::once(async { Ok::<_, Error>(debut) }).chain(suite)),
        )))
    }
}

async fn tranche(
    session: &mut BufReader<Connexion>,
    uid: u32,
    position: u32,
) -> Result<Option<(u32, Bytes)>, Error> {
    let commande = format!("UID FETCH {uid} (UID RFC822.SIZE BODY.PEEK[]<{position}.{TRANCHE}>)");
    relever(session, uid, &commande, |attrs| {
        let taille = attrs.iter().find_map(|a| match a {
            AttributeValue::Rfc822Size(n) => Some(*n),
            _ => None,
        });
        let octets = attrs.iter().find_map(|a| match a {
            AttributeValue::BodySection {
                section: None,
                index: Some(debut),
                data: Some(data),
            } if *debut == position => Some(data.as_ref()),
            _ => None,
        });
        let (Some(taille), Some(octets)) = (taille, octets) else {
            return Ok(None);
        };
        let attendu = taille
            .checked_sub(position)
            .ok_or("Position IMAP incohérente.")?
            .min(TRANCHE);
        if octets.len() != attendu as usize {
            return Err("Tranche IMAP incomplète.".into());
        }
        Ok(Some((taille, Bytes::copy_from_slice(octets))))
    })
    .await
}

/// Envoie une commande FETCH et garde ce que `extraire` relève dans la réponse
/// de la lettre. Les réponses qui concernent d’autres lettres sont ignorées.
pub(super) async fn relever<T>(
    session: &mut BufReader<Connexion>,
    uid: u32,
    commande: &str,
    mut extraire: impl FnMut(&[AttributeValue<'_>]) -> Result<Option<T>, Error>,
) -> Result<Option<T>, Error> {
    let mut releve = None;
    timeout(COMMAND_TIMEOUT, async {
        let tag = session.get_mut().0.run_command(commande).await?;
        loop {
            let cadre = reponse(session).await?;
            let (_, r) = Response::parse(&cadre).map_err(|_| "Réponse FETCH illisible.")?;
            if let Response::Done {
                tag: fin, status, ..
            } = &r
                && *fin == tag
            {
                return if *status == Status::Ok {
                    Ok(releve)
                } else {
                    Err(Error::from(Refus))
                };
            }
            if let Some(attrs) = attributs(&r, uid)
                && let Some(valeur) = extraire(attrs)?
            {
                releve = Some(valeur);
            }
        }
    })
    .await?
}
