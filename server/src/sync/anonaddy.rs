//! Pli reconnaît un transfert AnonAddy uniquement pour une adresse De déclarée
//! par l’exploitant. C’est au serveur de réception d’authentifier ce relais.

use lettre::Address;
use mail_parser::Headers;
use std::env;

use crate::Error;

#[derive(Default)]
pub(super) struct Relais(Vec<String>);

const VARIABLE: &str = "WEBMAIL_ANONADDY_RELAYS";
const CHAMPS: &str = "X-ANONADDY-ORIGINAL-SENDER FEEDBACK-ID";

fn adresse(texte: &str) -> Option<String> {
    let boite = texte.parse::<Address>().ok()?;
    Some(format!(
        "{}@{}",
        boite.user(),
        boite.domain().to_ascii_lowercase()
    ))
}

// Un champ dupliqué, même avec une casse différente, est ambigu.
fn unique<'a>(entetes: Headers<'a>, nom: &'static str) -> Option<&'a str> {
    let mut champs = entetes.all(nom);
    let valeur = champs.next()?.raw_value();
    champs
        .next()
        .is_none()
        .then_some(std::str::from_utf8(valeur).ok()?.trim())
}

impl Relais {
    pub(super) fn configuration() -> Result<Self, Error> {
        match env::var(VARIABLE) {
            Ok(valeur) => Self::lire(&valeur),
            Err(env::VarError::NotPresent) => Ok(Self::default()),
            Err(_) => Err(format!("{VARIABLE} illisible.").into()),
        }
    }

    pub(super) fn lire(valeur: &str) -> Result<Self, Error> {
        let mut relais = Vec::new();
        for saisie in valeur.split(',').map(str::trim).filter(|s| !s.is_empty()) {
            let boite = adresse(saisie).ok_or("Adresse de relais AnonAddy invalide.")?;
            if !relais.contains(&boite) {
                relais.push(boite);
            }
        }
        Ok(Self(relais))
    }

    pub(super) fn adresses(&self) -> &[String] {
        &self.0
    }

    // Aucun aller-retour ni en-tête supplémentaire si la fonction est inactive.
    pub(super) fn champs(&self, repondeur: bool) -> String {
        let absence = if repondeur {
            crate::absence::envoi::CHAMPS
        } else {
            ""
        };
        let autres = if self.0.is_empty() {
            String::new()
        } else if repondeur {
            " X-ANONADDY-ORIGINAL-SENDER".to_owned()
        } else {
            format!(" {CHAMPS}")
        };
        format!(
            "(UID ENVELOPE FLAGS INTERNALDATE RFC822.SIZE BODYSTRUCTURE BODY.PEEK[HEADER.FIELDS (REFERENCES{autres}{absence})])"
        )
    }

    pub(super) fn rattrapage(&self, uids: &str) -> String {
        format!("UID FETCH {uids} (UID ENVELOPE BODY.PEEK[HEADER.FIELDS ({CHAMPS})])")
    }

    pub(super) fn auteur(&self, de: &str, entetes: Headers<'_>) -> Option<String> {
        if !self.0.iter().any(|r| r == de) {
            return None;
        }
        // F distingue un transfert des notifications et des autres courriers du relais.
        let id = unique(entetes, "Feedback-ID")?
            .strip_prefix("F:")?
            .strip_suffix(":anonaddy")?;
        if id.is_empty() || id.contains(':') {
            return None;
        }
        let origine = adresse(unique(entetes, "X-AnonAddy-Original-Sender")?)?;
        (!self.0.contains(&origine)).then_some(origine)
    }
}
