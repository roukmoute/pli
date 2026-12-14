//! Redirection d’une boîte, sous `…/forwarding_addresses` : les adresses où Infomaniak
//! transfère le courrier reçu, et le sort de la copie que garde la boîte.
use hyper::Method;
use serde::Deserialize;
use serde_json::json;

use super::{Boite, Refus, donnee, drapeau};

const REDIRECTION: &str = "/forwarding_addresses";

/// La redirection telle que l’API la lit.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub struct Redirection {
    #[serde(default, deserialize_with = "drapeau")]
    pub is_enabled: bool,
    /// Ainsi nommées par l’API, avec un seul d.
    #[serde(default, rename = "redirect_adresses")]
    pub adresses: Vec<Cible>,
    /// Vrai quand la boîte efface le courrier qu’elle transfère, sans en garder de copie.
    #[serde(default, deserialize_with = "drapeau")]
    pub has_dont_deliver: bool,
}

/// Une adresse de destination.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub struct Cible {
    pub email: String,
}

impl Boite<'_> {
    pub(crate) async fn redirection(&self) -> Result<Redirection, Refus> {
        let corps = self.appeler(Method::GET, REDIRECTION, None).await?;
        donnee(&corps)
    }

    /// Transfère le courrier reçu à ces adresses ; `garder` en laisse une copie dans la boîte.
    pub(crate) async fn rediriger(&self, adresses: &[String], garder: bool) -> Result<(), Refus> {
        let corps = json!({
            "is_enabled": true,
            "redirect_addresses": adresses,
            "has_dont_deliver": !garder,
        });
        self.appeler(Method::PUT, REDIRECTION, Some(corps)).await?;
        Ok(())
    }

    /// Arrête la redirection : l’hébergeur retire alors toutes ses adresses.
    pub(crate) async fn arreter_redirection(&self) -> Result<(), Refus> {
        let corps = json!({ "is_enabled": false });
        self.appeler(Method::PUT, REDIRECTION, Some(corps)).await?;
        Ok(())
    }
}
