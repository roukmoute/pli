//! Pli envoie la réponse d’absence. Seule la redirection dépend de l’API du fournisseur.
pub(crate) mod envoi;
mod reglages;
#[cfg(test)]
mod tests;

use std::sync::Arc;

use axum::{
    Extension, Json, Router,
    extract::{State, rejection::JsonRejection},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::get,
};
use ring::aead::LessSafeKey;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    db::Database,
    http::{ApiError, api_error},
    infomaniak_api::{Api, Boite, Refus},
    regles::{ACCES_ABSENT, Explication, acces_confie, explication, nom_de_boite},
    session::CompteAuthentifie,
};

/// Nombre maximal d’adresses d’une redirection.
const DESTINATIONS_MAX: usize = 100;
/// Longueur maximale d’une adresse, en octets.
const ADRESSE_MAX: usize = 254;

pub(crate) struct Absences {
    api: Api,
    cle: Option<LessSafeKey>,
}

impl Absences {
    pub(crate) fn new(api: Api, cle: Option<LessSafeKey>) -> Self {
        Self { api, cle }
    }
}

pub(crate) fn router(absences: Absences) -> Router<Arc<Database>> {
    Router::new()
        .route(
            "/v1/auto-reply",
            get(reglages::lire)
                .put(reglages::regler)
                .delete(reglages::arreter),
        )
        .route(
            "/v1/forwarding",
            get(lire_redirection)
                .put(regler_redirection)
                .delete(arreter_redirection),
        )
        .layer(Extension(Arc::new(absences)))
}

enum Ecriture {
    Rediriger { adresses: Vec<String>, garder: bool },
    NePlusRediriger,
}

fn expliquer(refus: Refus) -> Explication {
    match refus {
        Refus::Droit => (
            StatusCode::FORBIDDEN,
            "droit_manquant",
            "Infomaniak refuse la redirection : le droit « Gérer les redirections » manque sur cette adresse.",
        ),
        Refus::Regle => (
            StatusCode::UNPROCESSABLE_ENTITY,
            "reglage_refuse",
            "Infomaniak refuse ce réglage.",
        ),
        Refus::Introuvable => (
            StatusCode::CONFLICT,
            "introuvable",
            "Infomaniak ne trouve pas ce Service Mail, cette adresse ou son adresse d’envoi.",
        ),
        autre => explication(autre),
    }
}

fn etat(acces: bool, relu: Option<Value>) -> Value {
    json!({ "acces": acces, "relu": relu.is_some(), "redirection": relu })
}

fn repondre(etat: Value, refus: Option<Explication>) -> Response {
    let Some((statut, code, message)) = refus else {
        return Json(etat).into_response();
    };
    // Le code seulement : ni jeton, ni adresse, ni texte de réponse.
    tracing::warn!(code, "Redirection refusée");
    let mut corps = etat;
    corps["code"] = json!(code);
    corps["message"] = json!(message);
    (statut, Json(corps)).into_response()
}

async fn relire(boite: &Boite<'_>) -> Result<Value, Refus> {
    let lue = boite.redirection().await?;
    let adresses: Vec<String> = lue.adresses.into_iter().map(|c| c.email).collect();
    let actif = (lue.is_enabled && !adresses.is_empty())
        .then(|| json!({ "adresses": adresses, "garder_copie": !lue.has_dont_deliver }));
    Ok(json!(actif))
}

impl Absences {
    /// Fait l’écriture éventuelle, relit la fonction chez l’hébergeur et répond l’état relu.
    async fn operer(
        &self,
        db: Arc<Database>,
        compte: CompteAuthentifie,
        ecriture: Option<Ecriture>,
    ) -> Result<Response, ApiError> {
        let Some((hebergement, jeton)) =
            acces_confie(db, self.cle.as_ref(), compte.account_id).await?
        else {
            let refus = ecriture.is_some().then_some(ACCES_ABSENT);
            return Ok(repondre(etat(false, None), refus));
        };
        let adresse = compte.address.as_str();
        let boite = self.api.boite(hebergement, nom_de_boite(adresse), &jeton);
        let issue = match ecriture {
            None => Ok(()),
            Some(Ecriture::Rediriger { adresses, garder }) => {
                boite.rediriger(&adresses, garder).await
            }
            Some(Ecriture::NePlusRediriger) => boite.arreter_redirection().await,
        };
        let relu = relire(&boite).await;
        let refus = issue.err().or_else(|| relu.as_ref().err().copied());
        Ok(repondre(etat(true, relu.ok()), refus.map(expliquer)))
    }
}

fn requete_invalide(message: &'static str) -> Result<Response, ApiError> {
    Err(api_error(
        StatusCode::UNPROCESSABLE_ENTITY,
        "requete_invalide",
        message,
    ))
}

async fn lire_redirection(
    State(db): State<Arc<Database>>,
    Extension(absences): Extension<Arc<Absences>>,
    compte: CompteAuthentifie,
) -> Result<Response, ApiError> {
    absences.operer(db, compte, None).await
}

#[derive(Deserialize)]
struct DemandeRedirection {
    adresses: Vec<String>,
    garder_copie: bool,
}

/// Une adresse plausible : une partie locale, un domaine, aucun blanc, et pas celle de la
/// boîte, que la redirection ferait boucler.
fn destination_valable(adresse: &str, boite: &str) -> bool {
    adresse.len() <= ADRESSE_MAX
        && adresse
            .split_once('@')
            .is_some_and(|(local, domaine)| !local.is_empty() && domaine.contains('.'))
        && !adresse.chars().any(|c| c.is_whitespace() || c.is_control())
        && !adresse.eq_ignore_ascii_case(boite)
}

async fn regler_redirection(
    State(db): State<Arc<Database>>,
    Extension(absences): Extension<Arc<Absences>>,
    compte: CompteAuthentifie,
    corps: Result<Json<DemandeRedirection>, JsonRejection>,
) -> Result<Response, ApiError> {
    let Ok(Json(demande)) = corps else {
        return requete_invalide("Redirection illisible.");
    };
    let mut adresses: Vec<String> = Vec::new();
    for adresse in demande.adresses.iter().map(|a| a.trim()) {
        if !adresses.iter().any(|a| a.eq_ignore_ascii_case(adresse)) {
            adresses.push(adresse.to_owned());
        }
    }
    if adresses.is_empty()
        || adresses.len() > DESTINATIONS_MAX
        || !adresses
            .iter()
            .all(|a| destination_valable(a, &compte.address))
    {
        return requete_invalide(
            "La redirection demande de une à cent adresses valables, autres que celle de la boîte.",
        );
    }
    let ecriture = Some(Ecriture::Rediriger {
        adresses,
        garder: demande.garder_copie,
    });
    absences.operer(db, compte, ecriture).await
}

async fn arreter_redirection(
    State(db): State<Arc<Database>>,
    Extension(absences): Extension<Arc<Absences>>,
    compte: CompteAuthentifie,
) -> Result<Response, ApiError> {
    let ecriture = Some(Ecriture::NePlusRediriger);
    absences.operer(db, compte, ecriture).await
}
