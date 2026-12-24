use std::{env, num::NonZeroU32};

use hex::FromHex;
use ring::{
    aead::{AES_256_GCM, Aad, LessSafeKey, Nonce, UnboundKey},
    digest::{self, Digest},
    rand::{SecureRandom, SystemRandom},
};

use crate::Error;

pub(crate) struct SessionConfig {
    pub key: Option<LessSafeKey>,
    ttl: NonZeroU32,
    confiance: NonZeroU32,
    pub(super) installation: Token,
}

impl SessionConfig {
    pub(crate) fn charger(
        dossier: &std::path::Path,
        db: &crate::db::Database,
    ) -> Result<Self, Error> {
        let key =
            super::cle::charger(dossier, &*db.reader()?, env::var("WEBMAIL_SECRET_KEY").ok())?;
        let commune = env::var("WEBMAIL_SESSION_TTL_SECONDS").ok();
        let confiance = env::var("WEBMAIL_TRUSTED_SESSION_TTL_SECONDS").ok();
        Self::avec_durees(Some(&key), commune.as_deref(), confiance.as_deref())
    }

    pub(super) fn duree(&self, confiance: bool) -> u32 {
        if confiance { self.confiance } else { self.ttl }.get()
    }

    #[cfg(test)]
    pub(crate) fn parse(key: Option<&str>, ttl: &str) -> Result<Self, Error> {
        Self::avec_durees(key, Some(ttl), None)
    }

    fn avec_durees(
        key: Option<&str>,
        commune: Option<&str>,
        confiance: Option<&str>,
    ) -> Result<Self, Error> {
        let key = key
            .filter(|value| !value.is_empty())
            .map(|value| {
                let bytes = <[u8; 32]>::from_hex(value)
                    .map_err(|_| "WEBMAIL_SECRET_KEY doit contenir 64 chiffres hexadécimaux.")?;
                UnboundKey::new(&AES_256_GCM, &bytes)
                    .map(LessSafeKey::new)
                    .map_err(|_| "Clé de chiffrement invalide.")
            })
            .transpose()?;
        Ok(Self {
            installation: Token::generate()?,
            key,
            ttl: commune.unwrap_or("28800").parse().map_err(|_| "WEBMAIL_SESSION_TTL_SECONDS doit être un entier strictement positif sur 32 bits.")?,
            confiance: confiance.or(commune).unwrap_or("2592000").parse().map_err(|_| "WEBMAIL_TRUSTED_SESSION_TTL_SECONDS doit être un entier strictement positif sur 32 bits.")?,
        })
    }
}

fn random_bytes<const N: usize>() -> Result<[u8; N], Error> {
    let mut bytes = [0; N];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| "Aléa système indisponible.")?;
    Ok(bytes)
}

/// Scelle un secret sous la clé du serveur, lié à son contexte : le même chiffré ne s’ouvre
/// pas sous un autre contexte. Le nonce aléatoire précède le chiffré et son étiquette.
fn sceller(key: &LessSafeKey, contexte: String, secret: String) -> Result<Vec<u8>, Error> {
    let nonce = random_bytes()?;
    let mut ciphertext = secret.into_bytes();
    key.seal_in_place_append_tag(
        Nonce::assume_unique_for_key(nonce),
        Aad::from(contexte),
        &mut ciphertext,
    )
    .map_err(|_| "Chiffrement indisponible.")?;
    let mut stored = nonce.to_vec();
    stored.append(&mut ciphertext);
    Ok(stored)
}

fn ouvrir(key: &LessSafeKey, contexte: String, stored: &mut [u8]) -> Result<String, Error> {
    let (nonce, ciphertext) = stored
        .split_at_mut_checked(ring::aead::NONCE_LEN)
        .ok_or("Secret incomplet.")?;
    let nonce = Nonce::try_assume_unique_for_key(nonce).map_err(|_| "Nonce invalide.")?;
    let plain = key
        .open_in_place(nonce, Aad::from(contexte), ciphertext)
        .map_err(|_| "Secret illisible.")?;
    Ok(std::str::from_utf8(plain)?.to_owned())
}

/// Secret de messagerie d’une adresse sur un profil serveur.
pub(crate) fn encrypt(
    key: &LessSafeKey,
    profile: i64,
    address: &str,
    secret: String,
) -> Result<Vec<u8>, Error> {
    sceller(key, format!("{profile}:{address}"), secret)
}

pub(crate) fn decrypt(
    key: &LessSafeKey,
    profile: i64,
    address: &str,
    stored: &mut [u8],
) -> Result<String, Error> {
    ouvrir(key, format!("{profile}:{address}"), stored)
}

/// Le service d’un jeton d’API qu’une boîte confie : l’API de la boîte (règles, absence,
/// redirection) ou kDrive.
#[derive(Clone, Copy, Debug)]
pub(crate) enum Jeton {
    Boite,
    Kdrive,
    Smtp,
}

impl Jeton {
    /// Le contexte du chiffrement distingue le jeton d’un secret de messagerie, d’un jeton
    /// d’un autre service et d’un jeton d’une autre boîte.
    fn contexte(self, compte: i64) -> String {
        match self {
            Self::Boite => format!("api:{compte}"),
            Self::Kdrive => format!("kdrive:{compte}"),
            Self::Smtp => format!("smtp:{compte}"),
        }
    }
}

pub(crate) fn chiffrer_jeton(
    key: &LessSafeKey,
    service: Jeton,
    compte: i64,
    jeton: String,
) -> Result<Vec<u8>, Error> {
    sceller(key, service.contexte(compte), jeton)
}

pub(crate) fn dechiffrer_jeton(
    key: &LessSafeKey,
    service: Jeton,
    compte: i64,
    stored: &mut [u8],
) -> Result<String, Error> {
    ouvrir(key, service.contexte(compte), stored)
}

/// Secret client d’un fournisseur d’identité, lié à son émetteur et à son identifiant client.
pub(crate) fn sceller_secret_client(
    key: &LessSafeKey,
    emetteur: &str,
    client: &str,
    secret: String,
) -> Result<Vec<u8>, Error> {
    sceller(key, format!("oidc:{emetteur}:{client}"), secret)
}

pub(crate) fn ouvrir_secret_client(
    key: &LessSafeKey,
    emetteur: &str,
    client: &str,
    stored: &mut [u8],
) -> Result<String, Error> {
    ouvrir(key, format!("oidc:{emetteur}:{client}"), stored)
}

pub(super) struct Token([u8; 32]);

impl Token {
    pub fn generate() -> Result<Self, Error> {
        Ok(Self(random_bytes()?))
    }

    pub fn parse(value: &str) -> Option<Self> {
        <[u8; 32]>::from_hex(value).ok().map(Self)
    }

    pub fn encode(&self) -> String {
        hex::encode(self.0)
    }

    pub fn hash(&self) -> Digest {
        digest::digest(&digest::SHA256, &self.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn une_duree_configuree_reste_prioritaire_sur_les_deux_valeurs_par_defaut() -> Result<(), Error>
    {
        for (commune, confiance, partage, personnel) in [
            (None, None, 28_800, 2_592_000),
            (Some("600"), None, 600, 600),
            (Some("300"), Some("600"), 300, 600),
            (None, Some("1200"), 28_800, 1200),
        ] {
            let config = SessionConfig::avec_durees(None, commune, confiance)?;
            assert_eq!(config.duree(false), partage);
            assert_eq!(config.duree(true), personnel);
        }
        assert!(SessionConfig::avec_durees(None, None, Some("0")).is_err());
        Ok(())
    }

    fn cle() -> LessSafeKey {
        SessionConfig::parse(Some(&"07".repeat(32)), "60")
            .unwrap()
            .key
            .unwrap()
    }

    #[test]
    fn un_jeton_ne_s_ouvre_que_pour_sa_boite_et_son_service() {
        let cle = cle();
        let scelle = chiffrer_jeton(&cle, Jeton::Boite, 4, "jeton-de-test".into()).unwrap();
        assert!(!scelle.windows(13).any(|w| w == b"jeton-de-test"));
        assert_eq!(
            scelle.len(),
            ring::aead::NONCE_LEN + 13 + AES_256_GCM.tag_len()
        );
        assert_eq!(
            dechiffrer_jeton(&cle, Jeton::Boite, 4, &mut scelle.clone()).unwrap(),
            "jeton-de-test"
        );
        assert!(dechiffrer_jeton(&cle, Jeton::Boite, 5, &mut scelle.clone()).is_err());
        // Ni secret de messagerie ni jeton : les deux contextes ne se confondent pas.
        let secret = encrypt(&cle, 4, "api", "jeton-de-test".into()).unwrap();
        assert!(dechiffrer_jeton(&cle, Jeton::Boite, 4, &mut secret.clone()).is_err());
        assert!(decrypt(&cle, 4, "api", &mut scelle.clone()).is_err());
        assert!(dechiffrer_jeton(&cle, Jeton::Boite, 4, &mut [0; 5]).is_err());
        // Le jeton d’un service ne s’ouvre pas pour l’autre.
        assert!(dechiffrer_jeton(&cle, Jeton::Kdrive, 4, &mut scelle.clone()).is_err());
        let kdrive = chiffrer_jeton(&cle, Jeton::Kdrive, 4, "jeton-kdrive".into()).unwrap();
        assert!(dechiffrer_jeton(&cle, Jeton::Boite, 4, &mut kdrive.clone()).is_err());
        assert_eq!(
            dechiffrer_jeton(&cle, Jeton::Kdrive, 4, &mut kdrive.clone()).unwrap(),
            "jeton-kdrive"
        );
    }

    #[test]
    fn un_secret_client_ne_s_ouvre_que_pour_son_emetteur_et_son_client() {
        let cle = cle();
        let emetteur = "https://idp.example/dex";
        let scelle = sceller_secret_client(&cle, emetteur, "pli", "secret-fictif".into()).unwrap();
        assert!(!scelle.windows(13).any(|w| w == b"secret-fictif"));
        assert_eq!(
            ouvrir_secret_client(&cle, emetteur, "pli", &mut scelle.clone()).unwrap(),
            "secret-fictif"
        );
        assert!(ouvrir_secret_client(&cle, emetteur, "autre", &mut scelle.clone()).is_err());
        assert!(
            ouvrir_secret_client(&cle, "https://autre.example", "pli", &mut scelle.clone())
                .is_err()
        );
        assert!(decrypt(&cle, 1, "pli", &mut scelle.clone()).is_err());
    }
}
