//! Publication des révisions vers un hub Mercure, sur un sujet privé par compte, et jetons
//! d’abonnement limités au compte de la session.
use std::env;

use hyper::{
    Method, Request,
    header::{AUTHORIZATION, CONTENT_TYPE},
};
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use ring::hmac;
use serde::Serialize;
use tokio_rustls::TlsConnector;

use super::jwt;
use crate::Error;

/// Le sujet privé des révisions d’un compte.
pub(crate) fn sujet(compte: i64) -> String {
    format!("urn:pli:compte:{compte}:revisions")
}

pub(crate) struct Mercure {
    hub: String,
    publication: hmac::Key,
    abonnement: hmac::Key,
    /// Émetteur de confiance du hub et audience de ses jetons.
    portee: (String, String),
    tls: TlsConnector,
    local: bool,
}

/// Ce qu’un navigateur présente au hub pour suivre son compte.
#[derive(Serialize)]
pub(crate) struct Abonnement {
    hub: String,
    jeton: String,
    sujet: String,
}

fn cle(nom: &str) -> Result<hmac::Key, Error> {
    let valeur = env::var(nom).map_err(|_| format!("{nom} manque à l’essai Mercure."))?;
    Ok(hmac::Key::new(hmac::HMAC_SHA256, valeur.as_bytes()))
}

fn maintenant() -> i64 {
    crate::horloge::maintenant()
}

impl Mercure {
    pub(super) fn depuis_env(hub: &str, local: bool) -> Result<Self, Error> {
        let emetteur = env::var("WEBMAIL_MERCURE_EMETTEUR")
            .unwrap_or_else(|_| "https://pli.recette.test".into());
        let audience = env::var("WEBMAIL_MERCURE_AUDIENCE").unwrap_or_else(|_| hub.to_owned());
        Ok(Self {
            hub: hub.to_owned(),
            publication: cle("WEBMAIL_MERCURE_CLE_PUBLICATION")?,
            abonnement: cle("WEBMAIL_MERCURE_CLE_ABONNEMENT")?,
            portee: (emetteur, audience),
            tls: mail_send::smtp::tls::build_tls_connector(false)?,
            local,
        })
    }

    fn portee(&self) -> (&str, &str) {
        (&self.portee.0, &self.portee.1)
    }

    pub(super) async fn publier(&self, compte: i64, revision: i64) -> Result<(), Error> {
        let sujet = sujet(compte);
        let jeton = jwt::jeton(
            &self.publication,
            self.portee(),
            "publish",
            std::slice::from_ref(&sujet),
            (maintenant(), 60),
        );
        let donnees = format!(r#"{{"compte":{compte},"revision":{revision}}}"#);
        let encoder = |v: &str| utf8_percent_encode(v, NON_ALPHANUMERIC).to_string();
        let corps = format!(
            "topic={}&data={}&private=on&type=revision&id={}",
            encoder(&sujet),
            encoder(&donnees),
            encoder(&format!("urn:pli:{compte}:{revision}")),
        );
        let requete = Request::builder()
            .method(Method::POST)
            .uri(&self.hub)
            .header(AUTHORIZATION, format!("Bearer {jeton}"))
            .header(CONTENT_TYPE, "application/x-www-form-urlencoded")
            .body(corps.into_bytes())?;
        let reponse = crate::infomaniak_api::envoyer(&self.tls, requete, self.local)
            .await
            .map_err(|_| "Hub Mercure injoignable.")?;
        if !reponse.status().is_success() {
            return Err(format!(
                "Le hub Mercure refuse la publication : {}",
                reponse.status()
            )
            .into());
        }
        Ok(())
    }

    /// Un jeton d’abonnement au seul sujet du compte, pour la durée de la session.
    pub(super) fn abonnement(&self, compte: i64, echeance: i64) -> Abonnement {
        let sujet = sujet(compte);
        let heure = maintenant();
        let jeton = jwt::jeton(
            &self.abonnement,
            self.portee(),
            "subscribe",
            std::slice::from_ref(&sujet),
            (heure, (echeance - heure).max(1)),
        );
        Abonnement {
            hub: self.hub.clone(),
            jeton,
            sujet,
        }
    }
}
