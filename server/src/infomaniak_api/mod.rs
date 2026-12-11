//! Client de l’API des filtres d’une boîte Infomaniak, sous
//! `/1/mail_hostings/{hébergement}/mailboxes/{boîte}/auth/filters` : lister, créer, modifier,
//! activer ou désactiver, supprimer et réordonner les règles de tri que l’hébergeur applique à
//! la réception, navigateur fermé. Une règle s’y désigne par son nom. Le jeton d’API ne
//! voyage que dans l’en-tête `Authorization` : ni journal, ni message d’erreur ne le portent.
#[cfg(any(test, feature = "fausse-api"))]
pub mod fausse;
#[cfg(test)]
mod tests;
mod transport;

use hyper::Method;
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio_rustls::TlsConnector;

use crate::Error;
use transport::Base;

/// API publique d’Infomaniak.
pub(crate) const API_INFOMANIAK: &str = "https://api.infomaniak.com";

/// Une règle de tri au format de l’API.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Filtre {
    pub name: String,
    pub is_enabled: bool,
    pub has_all_of: bool,
    #[serde(default)]
    pub conditions: Vec<Condition>,
    #[serde(default)]
    pub actions: Vec<Action>,
}

/// Le champ du message examiné (`from`, `to`, `subject`…), sa comparaison et sa valeur.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Condition {
    pub property: String,
    pub operator: String,
    pub value: String,
}

/// Ce que fait la règle (`move`, `copy`, `flag_seen`…) et sa cible : un dossier pour un
/// déplacement ou une copie, une adresse pour un transfert.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Action {
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
}

/// Pourquoi l’hébergeur n’a pas fait l’opération.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Refus {
    /// 401 : jeton inconnu, expiré, révoqué ou sans le périmètre « mail ».
    Jeton,
    /// 403 : le droit « Gérer les règles » manque à l’utilisateur sur cette adresse.
    Droit,
    /// 404 : Service Mail, adresse ou règle inconnus.
    Introuvable,
    /// 400 ou 422 : la règle ne convient pas à l’hébergeur.
    Regle,
    /// 429 : plus de requêtes que l’API n’en accepte par minute.
    Cadence,
    /// Autre statut, réseau coupé, délai dépassé ou réponse illisible.
    Indisponible,
}

impl Refus {
    fn du_statut(statut: u16) -> Self {
        match statut {
            401 => Self::Jeton,
            403 => Self::Droit,
            404 => Self::Introuvable,
            400 | 422 => Self::Regle,
            429 => Self::Cadence,
            _ => Self::Indisponible,
        }
    }
}

/// L’API d’un hébergeur : son adresse et la vérification TLS de ses certificats.
pub(crate) struct Api {
    base: Base,
    tls: TlsConnector,
}

impl Api {
    /// `local` permet `http://` vers une adresse de bouclage, comme la fausse API des tests.
    pub(crate) fn new(url: &str, local: bool) -> Result<Self, Error> {
        Ok(Self::avec_tls(
            url,
            local,
            mail_send::smtp::tls::build_tls_connector(false)?,
        )?)
    }

    fn avec_tls(url: &str, local: bool, tls: TlsConnector) -> Result<Self, &'static str> {
        let base = Base::lire(url, local).ok_or(
            "WEBMAIL_INFOMANIAK_API doit être une URL https, ou http vers une adresse de bouclage avec les profils de test.",
        )?;
        Ok(Self { base, tls })
    }

    pub(crate) fn boite<'a>(&'a self, hebergement: i64, nom: &'a str, jeton: &'a str) -> Boite<'a> {
        Boite {
            api: self,
            hebergement,
            nom,
            jeton,
        }
    }
}

/// Les filtres d’une boîte, vus par l’utilisateur du jeton : le Service Mail et le nom de
/// la boîte, ce qui précède l’@ de son adresse.
pub(crate) struct Boite<'a> {
    api: &'a Api,
    hebergement: i64,
    nom: &'a str,
    jeton: &'a str,
}

#[derive(Deserialize)]
struct Reponse<T> {
    data: T,
}

#[derive(Deserialize)]
struct Filtres {
    filters: Vec<Filtre>,
}

impl Boite<'_> {
    async fn appeler(
        &self,
        methode: Method,
        suite: &str,
        corps: Option<serde_json::Value>,
    ) -> Result<bytes::Bytes, Refus> {
        let chemin = format!(
            "/1/mail_hostings/{}/mailboxes/{}/auth/filters{suite}",
            self.hebergement,
            utf8_percent_encode(self.nom, NON_ALPHANUMERIC)
        );
        // Toute requête autre que GET porte un corps JSON, fût-il vide.
        let corps = corps.map(|valeur| valeur.to_string().into_bytes());
        transport::echanger(
            &self.api.base,
            &self.api.tls,
            methode,
            &chemin,
            self.jeton,
            corps,
        )
        .await
    }

    /// Les règles de la boîte, dans l’ordre où l’hébergeur les applique.
    pub(crate) async fn lister(&self) -> Result<Vec<Filtre>, Refus> {
        let corps = self.appeler(Method::GET, "", None).await?;
        serde_json::from_slice::<Reponse<Filtres>>(&corps)
            .map(|reponse| reponse.data.filters)
            .map_err(|_| Refus::Indisponible)
    }

    /// Ajoute la règle après les autres.
    pub(crate) async fn creer(&self, filtre: &Filtre) -> Result<(), Refus> {
        self.appeler(Method::POST, "", Some(json!(filtre))).await?;
        Ok(())
    }

    /// Remplace la règle nommée `ancien`, nom compris.
    pub(crate) async fn modifier(&self, ancien: &str, filtre: &Filtre) -> Result<(), Refus> {
        let mut corps = json!(filtre);
        corps["old_name"] = json!(ancien);
        self.appeler(Method::PATCH, "", Some(corps)).await?;
        Ok(())
    }

    pub(crate) async fn activer(&self, nom: &str, active: bool) -> Result<(), Refus> {
        let corps = json!({ "name": nom, "is_enabled": active });
        self.appeler(Method::PUT, "/set_activation", Some(corps))
            .await?;
        Ok(())
    }

    pub(crate) async fn supprimer(&self, nom: &str) -> Result<(), Refus> {
        let suite = format!("?name={}", utf8_percent_encode(nom, NON_ALPHANUMERIC));
        self.appeler(Method::DELETE, &suite, Some(json!({})))
            .await?;
        Ok(())
    }

    /// Range les règles dans l’ordre de ces noms.
    pub(crate) async fn reordonner(&self, ordre: &[String]) -> Result<(), Refus> {
        let corps = json!({ "order": ordre });
        self.appeler(Method::PUT, "/reorder", Some(corps)).await?;
        Ok(())
    }
}
