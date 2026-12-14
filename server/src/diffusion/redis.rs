//! Redis pour l’essai : Pub/Sub des révisions entre instances, et cache de `/v1/changes`
//! par compte et par révision. Un client RESP minimal suffit à PUBLISH, SUBSCRIBE, GET et
//! SET. Redis Pub/Sub distribue au plus une fois : un message perdu se rattrape par le
//! journal durable des révisions.
use std::{collections::HashMap, future::Future, pin::Pin, sync::Arc, time::Duration};

use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::TcpStream,
    sync::Mutex,
};

use crate::{Error, db::Database};

const CANAL: &str = "pli:revisions";
/// Durée de vie d’une réponse gardée : sa clé change avec la révision du compte.
pub(crate) const DUREE_CACHE: u32 = 300;

#[derive(Debug, PartialEq)]
pub(super) enum Reponse {
    Simple(String),
    Erreur(String),
    Entier(i64),
    Chaine(Option<Vec<u8>>),
    Tableau(Option<Vec<Reponse>>),
}

type Flux = BufReader<TcpStream>;

pub(super) fn encoder(arguments: &[&[u8]]) -> Vec<u8> {
    let mut trame = format!("*{}\r\n", arguments.len()).into_bytes();
    for argument in arguments {
        trame.extend_from_slice(format!("${}\r\n", argument.len()).as_bytes());
        trame.extend_from_slice(argument);
        trame.extend_from_slice(b"\r\n");
    }
    trame
}

async fn ligne(flux: &mut Flux) -> Result<String, Error> {
    let mut ligne = String::new();
    if flux.read_line(&mut ligne).await? == 0 {
        return Err("Connexion Redis fermée.".into());
    }
    Ok(ligne.trim_end_matches(['\r', '\n']).to_owned())
}

pub(super) fn lire(
    flux: &mut Flux,
) -> Pin<Box<dyn Future<Output = Result<Reponse, Error>> + Send + '_>> {
    Box::pin(async move {
        let ligne = ligne(flux).await?;
        let (genre, reste) = ligne.split_at_checked(1).ok_or("Réponse Redis vide.")?;
        Ok(match genre {
            "+" => Reponse::Simple(reste.to_owned()),
            "-" => Reponse::Erreur(reste.to_owned()),
            ":" => Reponse::Entier(reste.parse()?),
            "$" => {
                let taille: i64 = reste.parse()?;
                if taille < 0 {
                    Reponse::Chaine(None)
                } else {
                    let mut octets = vec![0; taille as usize + 2];
                    flux.read_exact(&mut octets).await?;
                    octets.truncate(taille as usize);
                    Reponse::Chaine(Some(octets))
                }
            }
            "*" => {
                let nombre: i64 = reste.parse()?;
                if nombre < 0 {
                    Reponse::Tableau(None)
                } else {
                    let mut elements = Vec::with_capacity(nombre as usize);
                    for _ in 0..nombre {
                        elements.push(lire(flux).await?);
                    }
                    Reponse::Tableau(Some(elements))
                }
            }
            _ => return Err("Réponse Redis illisible.".into()),
        })
    })
}

/// `compte revision`, la charge d’un message du canal.
pub(super) fn annonce(message: &Reponse) -> Option<(i64, i64)> {
    let Reponse::Tableau(Some(parties)) = message else {
        return None;
    };
    let [
        Reponse::Chaine(Some(genre)),
        _,
        Reponse::Chaine(Some(charge)),
    ] = parties.as_slice()
    else {
        return None;
    };
    if genre != b"message" {
        return None;
    }
    let (compte, revision) = std::str::from_utf8(charge).ok()?.split_once(' ')?;
    Some((compte.parse().ok()?, revision.parse().ok()?))
}

pub(crate) struct Redis {
    adresse: String,
    connexion: Mutex<Option<Flux>>,
    /// Dernière révision publiée ou reçue de chaque compte : une révision venue d’une autre
    /// instance ne repart pas.
    connues: std::sync::Mutex<HashMap<i64, i64>>,
}

impl Redis {
    pub(super) fn new(adresse: &str) -> Self {
        Self {
            adresse: adresse.to_owned(),
            connexion: Mutex::default(),
            connues: Default::default(),
        }
    }

    async fn commande(&self, arguments: &[&[u8]]) -> Result<Reponse, Error> {
        let mut garde = self.connexion.lock().await;
        if garde.is_none() {
            *garde = Some(BufReader::new(TcpStream::connect(&self.adresse).await?));
        }
        let flux = garde.as_mut().ok_or("Connexion Redis absente.")?;
        let echange = async {
            flux.get_mut().write_all(&encoder(arguments)).await?;
            lire(flux).await
        };
        let reponse = echange.await;
        if reponse.is_err() {
            *garde = None;
        }
        reponse
    }

    /// Vrai si la révision est neuve pour cette instance ; elle devient connue.
    pub(super) fn retenir(&self, compte: i64, revision: i64) -> bool {
        let mut connues = self.connues.lock().unwrap_or_else(|e| e.into_inner());
        let connue = connues.entry(compte).or_insert(0);
        let neuve = revision > *connue;
        *connue = (*connue).max(revision);
        neuve
    }

    pub(super) async fn publier(&self, compte: i64, revision: i64) -> Result<(), Error> {
        let charge = format!("{compte} {revision}");
        self.commande(&[b"PUBLISH", CANAL.as_bytes(), charge.as_bytes()])
            .await?;
        Ok(())
    }

    /// Relaie aux flux SSE de cette instance les révisions publiées par les autres.
    pub(super) async fn ecouter(self: Arc<Self>, db: Arc<Database>) {
        loop {
            if let Err(erreur) = self.abonner(&db).await {
                tracing::warn!(%erreur, "Abonnement Redis interrompu");
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
    }

    async fn abonner(&self, db: &Database) -> Result<(), Error> {
        let mut flux = BufReader::new(TcpStream::connect(&self.adresse).await?);
        flux.get_mut()
            .write_all(&encoder(&[b"SUBSCRIBE", CANAL.as_bytes()]))
            .await?;
        lire(&mut flux).await?;
        loop {
            if let Some((compte, revision)) = annonce(&lire(&mut flux).await?) {
                self.retenir(compte, revision);
                db.annoncer(compte);
            }
        }
    }

    pub(crate) async fn lire_cache(&self, cle: &str) -> Option<Vec<u8>> {
        match self.commande(&[b"GET", cle.as_bytes()]).await {
            Ok(Reponse::Chaine(valeur)) => valeur,
            _ => None,
        }
    }

    pub(crate) async fn garder(&self, cle: &str, valeur: &[u8]) {
        let duree = DUREE_CACHE.to_string();
        let gardee = self
            .commande(&[b"SET", cle.as_bytes(), valeur, b"EX", duree.as_bytes()])
            .await;
        if !matches!(gardee, Ok(Reponse::Simple(_))) {
            tracing::warn!("Réponse non gardée dans Redis");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    async fn flux(octets: &'static [u8]) -> Flux {
        let ecoute = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let adresse = ecoute.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut socket, _) = ecoute.accept().await.unwrap();
            socket.write_all(octets).await.unwrap();
        });
        BufReader::new(TcpStream::connect(adresse).await.unwrap())
    }

    #[test]
    fn encode_une_commande_en_tableau_de_chaines() {
        assert_eq!(
            encoder(&[b"PUBLISH", b"pli:revisions", b"3 12"]),
            b"*3\r\n$7\r\nPUBLISH\r\n$13\r\npli:revisions\r\n$4\r\n3 12\r\n".to_vec()
        );
    }

    #[tokio::test]
    async fn lit_chaque_genre_de_reponse() {
        let mut f = flux(
            b"+OK\r\n-ERR non\r\n:42\r\n$-1\r\n$3\r\nabc\r\n*-1\r\n*2\r\n$1\r\nx\r\n:1\r\n?\r\n",
        )
        .await;
        assert_eq!(lire(&mut f).await.unwrap(), Reponse::Simple("OK".into()));
        assert_eq!(
            lire(&mut f).await.unwrap(),
            Reponse::Erreur("ERR non".into())
        );
        assert_eq!(lire(&mut f).await.unwrap(), Reponse::Entier(42));
        assert_eq!(lire(&mut f).await.unwrap(), Reponse::Chaine(None));
        assert_eq!(
            lire(&mut f).await.unwrap(),
            Reponse::Chaine(Some(b"abc".to_vec()))
        );
        assert_eq!(lire(&mut f).await.unwrap(), Reponse::Tableau(None));
        assert_eq!(
            lire(&mut f).await.unwrap(),
            Reponse::Tableau(Some(vec![
                Reponse::Chaine(Some(b"x".to_vec())),
                Reponse::Entier(1)
            ]))
        );
        assert!(lire(&mut f).await.is_err());
        assert!(lire(&mut f).await.is_err());
    }

    #[test]
    fn lit_une_annonce_du_canal_et_ignore_le_reste() {
        let message = |genre: &[u8], charge: &[u8]| {
            Reponse::Tableau(Some(vec![
                Reponse::Chaine(Some(genre.to_vec())),
                Reponse::Chaine(Some(CANAL.as_bytes().to_vec())),
                Reponse::Chaine(Some(charge.to_vec())),
            ]))
        };
        assert_eq!(annonce(&message(b"message", b"3 12")), Some((3, 12)));
        assert_eq!(annonce(&message(b"subscribe", b"3 12")), None);
        assert_eq!(annonce(&message(b"message", b"3")), None);
        assert_eq!(annonce(&message(b"message", b"x 12")), None);
        assert_eq!(annonce(&Reponse::Entier(1)), None);
    }

    #[test]
    fn ne_republie_pas_une_revision_deja_connue() {
        let redis = Redis::new("127.0.0.1:1");
        assert!(redis.retenir(3, 12));
        assert!(!redis.retenir(3, 12));
        assert!(!redis.retenir(3, 11));
        assert!(redis.retenir(3, 13));
        assert!(redis.retenir(4, 1));
    }
}
