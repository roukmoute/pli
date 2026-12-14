//! Réponse automatique d’une boîte. Infomaniak en garde des modèles, sous
//! `…/auto_reply/model`, dont un seul est actif à la fois : en activer un désactive les
//! autres. Un modèle porte son texte et, en secondes Unix, le début et la fin de sa période ;
//! l’API ne garde aucun fuseau. L’ajout exige l’adresse d’où part la réponse, désignée par
//! l’identifiant d’une adresse validée de la boîte.
use hyper::Method;
use serde::Deserialize;
use serde_json::json;

use super::{Boite, Refus, donnee, drapeau};

const MODELES: &str = "/auto_reply/model";

/// Un modèle de réponse automatique, tel que l’API le liste.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub struct Repondeur {
    pub id: i64,
    pub name: String,
    pub message: String,
    #[serde(deserialize_with = "drapeau")]
    pub is_active: bool,
    #[serde(default)]
    pub started_at: Option<i64>,
    #[serde(default)]
    pub ended_at: Option<i64>,
    /// Adresses validées d’où une réponse peut partir.
    #[serde(default)]
    pub valid_emails: Vec<AdresseValidee>,
}

/// Une adresse d’où une réponse peut partir : celle de la boîte, un alias…
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub struct AdresseValidee {
    pub id: i64,
    pub email: String,
    /// L’adresse de la boîte elle-même.
    #[serde(default, deserialize_with = "drapeau")]
    pub is_account: bool,
}

/// Ce que Pli règle d’une réponse : son texte et sa période, en secondes Unix.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Absence {
    pub message: String,
    pub debut: Option<i64>,
    pub fin: Option<i64>,
}

#[derive(Deserialize)]
struct Signatures {
    #[serde(default)]
    valid_emails: Vec<AdresseValidee>,
}

impl Boite<'_> {
    /// Les modèles de la boîte, actifs ou non.
    pub(crate) async fn repondeurs(&self) -> Result<Vec<Repondeur>, Refus> {
        let corps = self.appeler(Method::GET, MODELES, None).await?;
        donnee(&corps)
    }

    /// Les adresses validées de la boîte, que donne aussi la liste de ses signatures : la
    /// seule source quand la boîte n’a encore aucun modèle.
    pub(crate) async fn adresses_validees(&self) -> Result<Vec<AdresseValidee>, Refus> {
        let corps = self.appeler(Method::GET, "/signatures", None).await?;
        donnee::<Signatures>(&corps).map(|signatures| signatures.valid_emails)
    }

    /// Ajoute un modèle, que l’hébergeur crée inactif ; rend son identifiant.
    pub(crate) async fn creer_repondeur(
        &self,
        nom: &str,
        absence: &Absence,
        expediteur: i64,
    ) -> Result<i64, Refus> {
        let mut corps = json!({
            "name": nom,
            "message": absence.message,
            "is_recurrent": false,
            "reply_from_id": expediteur,
        });
        // L’ajout ne porte que les bornes connues.
        if let Some(debut) = absence.debut {
            corps["started_at"] = json!(debut);
        }
        if let Some(fin) = absence.fin {
            corps["ended_at"] = json!(fin);
        }
        let reponse = self.appeler(Method::POST, MODELES, Some(corps)).await?;
        donnee(&reponse)
    }

    /// Active le modèle avec ce texte et cette période, sans répétition par jour ; une borne
    /// absente s’efface.
    pub(crate) async fn activer_repondeur(&self, id: i64, absence: &Absence) -> Result<(), Refus> {
        let corps = json!({
            "is_active": true,
            "message": absence.message,
            "is_recurrent": false,
            "started_at": absence.debut,
            "ended_at": absence.fin,
        });
        let suite = format!("{MODELES}/{id}");
        self.appeler(Method::PATCH, &suite, Some(corps)).await?;
        Ok(())
    }

    pub(crate) async fn desactiver_repondeur(&self, id: i64) -> Result<(), Refus> {
        let suite = format!("{MODELES}/{id}");
        let corps = json!({ "is_active": false });
        self.appeler(Method::PATCH, &suite, Some(corps)).await?;
        Ok(())
    }
}
