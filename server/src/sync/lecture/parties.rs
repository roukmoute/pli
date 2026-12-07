use async_imap::imap_proto::{AttributeValue, SectionPath};
use axum::body::{Body, Bytes};
use futures_util::{StreamExt, stream};
use mail_parser::Encoding;
use tokio::io::BufReader;

use super::{
    Lecteur,
    original::{Connexion, TRANCHE, relever},
};
use crate::{Error, lecture::Cle};

// Une partie en cours de lecture et ce qu’il reste à décoder.
struct Lecture {
    session: BufReader<Connexion>,
    section: String,
    numeros: Vec<u32>,
    decodeur: Decodeur,
    position: u32,
}

impl Lecteur {
    /// Lit une partie de la lettre par tranches et la décode au fil de la lecture.
    /// La première tranche confirme la partie avant l’envoi des en-têtes HTTP.
    pub(crate) async fn partie(
        &self,
        compte: i64,
        cle: Cle,
        chemin: &str,
        section: &str,
        encodage: Encoding,
    ) -> Result<Option<Body>, Error> {
        let session = self.session(compte, cle.generation, chemin, false).await?;
        let mut lecture = Lecture {
            session: BufReader::new(Connexion(session)),
            section: section.to_owned(),
            numeros: section
                .split('.')
                .map(str::parse)
                .collect::<Result<_, _>>()?,
            decodeur: Decodeur::new(encodage),
            position: 0,
        };
        let Some((debut, encore)) = lecture.suivante(cle.uid).await? else {
            return Ok(None);
        };
        let suite = stream::try_unfold(encore.then_some(lecture), move |lecture| async move {
            let Some(mut lecture) = lecture else {
                return Ok(None);
            };
            let (octets, encore) = lecture
                .suivante(cle.uid)
                .await?
                .ok_or("Pièce disparue pendant le téléchargement.")?;
            Ok(Some((octets, encore.then_some(lecture))))
        });
        Ok(Some(Body::from_stream(
            stream::once(async move { Ok::<_, Error>(debut) }).chain(suite),
        )))
    }
}

impl Lecture {
    // Décode la tranche suivante et dit s’il en reste. Une tranche plus courte
    // que les autres est la dernière.
    async fn suivante(&mut self, uid: u32) -> Result<Option<(Bytes, bool)>, Error> {
        let commande = format!(
            "UID FETCH {uid} (UID BODY.PEEK[{}]<{}.{TRANCHE}>)",
            self.section, self.position
        );
        let (numeros, position) = (&self.numeros, self.position);
        let Some(octets) = relever(&mut self.session, uid, &commande, |attrs| {
            Ok(attrs.iter().find_map(|a| match a {
                AttributeValue::BodySection {
                    section: Some(SectionPath::Part(chemin, None)),
                    index: Some(debut),
                    data,
                } if chemin == numeros && *debut == position => {
                    Some(Bytes::copy_from_slice(data.as_deref().unwrap_or_default()))
                }
                _ => None,
            }))
        })
        .await?
        else {
            return Ok(None);
        };
        let suite = octets.len() == TRANCHE as usize;
        self.position += octets.len() as u32;
        Ok(Some((
            Bytes::from(self.decodeur.pousser(&octets, !suite)),
            suite,
        )))
    }
}

/// Décode une partie reçue par tranches. Chaque tranche ne livre que ce qui se
/// décode seul : des groupes complets de quatre symboles en base64, des lignes
/// entières en quoted-printable. Le reste attend la tranche suivante, si bien que
/// la suite des morceaux donne le décodage de la partie entière.
struct Decodeur {
    encodage: Encoding,
    reste: Vec<u8>,
}

impl Decodeur {
    fn new(encodage: Encoding) -> Self {
        Self {
            encodage,
            reste: Vec::new(),
        }
    }

    fn pousser(&mut self, octets: &[u8], fin: bool) -> Vec<u8> {
        self.reste.extend_from_slice(octets);
        let coupure = match self.encodage {
            Encoding::Base64 if !fin => groupes(&self.reste),
            Encoding::QuotedPrintable if !fin => lignes(&self.reste),
            _ => self.reste.len(),
        };
        let mut sortie = Vec::new();
        self.encodage
            .decode_append(&self.reste[..coupure], &mut sortie);
        self.reste.drain(..coupure);
        sortie
    }
}

// Fin du dernier groupe complet de quatre symboles base64.
fn groupes(octets: &[u8]) -> usize {
    let mut symboles = 0;
    let mut coupure = 0;
    for (i, octet) in octets.iter().enumerate() {
        if !octet.is_ascii_whitespace() {
            symboles += 1;
            if symboles % 4 == 0 {
                coupure = i + 1;
            }
        }
    }
    coupure
}

// Fin de la dernière ligne complète.
fn lignes(octets: &[u8]) -> usize {
    octets
        .iter()
        .rposition(|&o| o == b'\n')
        .map_or(0, |i| i + 1)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn morceaux(encodage: Encoding, coupes: &[&[u8]]) -> Vec<Vec<u8>> {
        let mut decodeur = Decodeur::new(encodage);
        let dernier = coupes.len() - 1;
        coupes
            .iter()
            .enumerate()
            .map(|(i, octets)| decodeur.pousser(octets, i == dernier))
            .collect()
    }

    #[test]
    fn livre_chaque_groupe_base64_complet_et_garde_la_suite() {
        let sorties = morceaux(Encoding::Base64, &[b"QUJD\r\nRE", b"VG\r\n"]);
        assert_eq!(sorties, [b"ABC".to_vec(), b"DEF".to_vec()]);
        // Des lignes de deux symboles forment des groupes à cheval sur deux lignes.
        let sorties = morceaux(Encoding::Base64, &[b"QU\r\nJD\r\nRE\r\n", b"VG"]);
        assert_eq!(sorties, [b"ABC".to_vec(), b"DEF".to_vec()]);
        assert_eq!(
            morceaux(Encoding::Base64, &[b"QQ", b"==\r\n"]),
            [Vec::new(), b"A".to_vec()]
        );
    }

    #[test]
    fn livre_les_lignes_quoted_printable_entieres() {
        let sorties = morceaux(
            Encoding::QuotedPrintable,
            &[b"Caf=C3=A9 =\r\nau", b" lait\r\nfin"],
        );
        assert_eq!(sorties, ["Café ".as_bytes(), b"au lait\r\nfin"]);
        // Sans fin de ligne, rien ne part : l’échappement peut se poursuivre plus loin.
        let sorties = morceaux(Encoding::QuotedPrintable, &[b"Caf=C", b"3=A9\r\n"]);
        assert_eq!(sorties, [Vec::new(), "Café\r\n".as_bytes().to_vec()]);
    }

    #[test]
    fn rend_tels_quels_les_octets_sans_codage() {
        let sorties = morceaux(Encoding::None, &[b"%PDF", b"-1.4\n", b""]);
        assert_eq!(sorties, [b"%PDF".to_vec(), b"-1.4\n".to_vec(), Vec::new()]);
    }

    #[test]
    fn donne_le_decodage_entier_quelle_que_soit_la_coupure() {
        let corps: [(Encoding, &[u8]); 3] = [
            (
                Encoding::Base64,
                b"JVBERi0xLjQKJcOkw7zDtsOfCjIgMCBvYmoKPDwvTGVuZ3RoIDMgMCBSL0ZpbHRlci9GbGF0ZURl\r\nY29kZT4+CnN0cmVhbQp4nE2PQQ==\r\n",
            ),
            (
                Encoding::QuotedPrintable,
                b"Le plan =C3=A0 jour, avec une ligne tr=C3=A8s longue qui se poursuit =\r\nsur la ligne suivante.\r\nFin=3D\r\n",
            ),
            (Encoding::None, b"<svg><script>alert(1)</script></svg>\r\n"),
        ];
        for (encodage, corps) in corps {
            let attendu = encodage.decode(corps).into_owned();
            for coupe in 0..=corps.len() {
                let (debut, fin) = corps.split_at(coupe);
                assert_eq!(
                    morceaux(encodage, &[debut, fin]).concat(),
                    attendu,
                    "coupe {coupe}"
                );
            }
        }
    }
}
