//! Brouillons de rédaction : enregistrement par version attendue, lecture et abandon.

mod lettre;
mod reponse;
mod stockage;

use std::sync::Arc;

use axum::{
    Extension, Json, Router,
    extract::{MatchedPath, Path, State, rejection::JsonRejection},
    http::StatusCode,
    routing::{get, post},
};
use serde::{Deserialize, Serialize};

use crate::{
    db::Database,
    http::{ApiError, api_error},
    lecture::{Cle, assainir_redaction, situer, sqlite},
    operations::identifiant,
    session::CompteAuthentifie,
    sync::Lecteur,
};
pub(crate) use lettre::EN_TETE;
use reponse::Genre;
pub(crate) use stockage::{Attente, comptes_en_attente, conclure, prochain};
use stockage::{Brouillon, Demande, Obstacle, Resume};

pub(crate) fn router(lecteur: Lecteur) -> Router<Arc<Database>> {
    Router::new()
        .route("/v1/drafts", get(lister))
        .route(
            "/v1/drafts/{id}",
            get(lire).put(enregistrer).delete(abandonner),
        )
        .route("/v1/messages/{id}/reply", post(preparer))
        .route("/v1/messages/{id}/reply-all", post(preparer))
        .route("/v1/messages/{id}/forward", post(preparer))
        .layer(Extension(lecteur))
}

fn invalide(statut: StatusCode) -> ApiError {
    api_error(statut, "brouillon_invalide", "Brouillon invalide.")
}

// Statut, code et message d’un refus propre aux brouillons.
type Refus = (StatusCode, &'static str, &'static str);
const INTROUVABLE: Refus = (
    StatusCode::NOT_FOUND,
    "brouillon_introuvable",
    "Ce brouillon est introuvable.",
);
const PERIME: Refus = (
    StatusCode::CONFLICT,
    "brouillon_perime",
    "Ce brouillon a changé depuis sa dernière lecture.",
);

const ABSENTE: Refus = (
    StatusCode::NOT_FOUND,
    "courrier_introuvable",
    "Ce courrier est introuvable.",
);
const INJOIGNABLE: Refus = (
    StatusCode::SERVICE_UNAVAILABLE,
    "messagerie_indisponible",
    "La messagerie n’a pas rendu ce courrier.",
);
const OCCUPE: Refus = (
    StatusCode::CONFLICT,
    "brouillon_existant",
    "Un autre brouillon porte déjà cet identifiant.",
);

fn refus((statut, code, message): Refus) -> ApiError {
    api_error(statut, code, message)
}

// Une ligne d’en-tête : bornée, sans retour à la ligne ni autre caractère de commande.
fn ligne(texte: &str, longueur: usize) -> bool {
    texte.chars().count() <= longueur && !texte.contains(char::is_control)
}

fn valide(demande: &Demande) -> bool {
    let contact = |contact: &stockage::Contact| {
        ligne(&contact.address, 320) && contact.name.as_deref().is_none_or(|nom| ligne(nom, 200))
    };
    demande.destinataires.tous().all(contact) && ligne(&demande.objet, 998)
}

#[derive(Serialize)]
struct Liste {
    brouillons: Vec<Resume>,
}

async fn lister(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
) -> Result<Json<Liste>, ApiError> {
    let brouillons = sqlite(db, move |db| {
        stockage::lister(&*db.reader()?, compte.account_id)
    })
    .await?;
    Ok(Json(Liste { brouillons }))
}

async fn lire(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Path(id): Path<String>,
) -> Result<Json<Brouillon>, ApiError> {
    sqlite(db, move |db| {
        stockage::lire(&*db.reader()?, compte.account_id, &id)
    })
    .await?
    .map(Json)
    .ok_or_else(|| refus(INTROUVABLE))
}

async fn enregistrer(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Extension(lecteur): Extension<Lecteur>,
    Path(id): Path<String>,
    entree: Result<Json<Demande>, JsonRejection>,
) -> Result<Json<Brouillon>, ApiError> {
    let Json(mut demande) = entree.map_err(|e| invalide(e.status()))?;
    if !identifiant(&id) || !valide(&demande) {
        return Err(invalide(StatusCode::BAD_REQUEST));
    }
    let compte = compte.account_id;
    let issue = sqlite(db, move |db| {
        demande.html = assainir_redaction(&demande.html);
        stockage::enregistrer(db, compte, &id, &demande)
    })
    .await?;
    let brouillon = issue.map_err(|obstacle| {
        refus(match obstacle {
            Obstacle::Perime => PERIME,
            Obstacle::Introuvable => INTROUVABLE,
        })
    })?;
    // La réponse part sans attendre la messagerie.
    lecteur.appliquer(compte);
    Ok(Json(brouillon))
}

async fn abandonner(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Extension(lecteur): Extension<Lecteur>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let compte = compte.account_id;
    if !sqlite(db, move |db| stockage::abandonner(db, compte, &id)).await? {
        return Err(refus(INTROUVABLE));
    }
    lecteur.appliquer(compte);
    Ok(StatusCode::NO_CONTENT)
}

/// Identifiant que le navigateur donne au brouillon à créer.
#[derive(Deserialize)]
struct Creation {
    id: String,
}

// Crée le brouillon d’une réponse, d’une réponse à tous ou d’un transfert. La lettre
// d’origine est relue dans la messagerie : ses en-têtes disent à qui répondre.
async fn preparer(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Extension(lecteur): Extension<Lecteur>,
    route: MatchedPath,
    Path(message): Path<String>,
    entree: Result<Json<Creation>, JsonRejection>,
) -> Result<Json<Brouillon>, ApiError> {
    let Json(Creation { id }) = entree.map_err(|e| invalide(e.status()))?;
    // La fin de la route nomme le geste : `reply`, `reply-all` ou `forward`.
    let action = route.as_str().rsplit('/').next().unwrap_or_default();
    let (Some(genre), true) = (Genre::lire(action), identifiant(&id)) else {
        return Err(invalide(StatusCode::BAD_REQUEST));
    };
    let action = action.to_owned();
    let compte = compte.account_id;
    let cle = Cle::lire(&message).ok_or_else(|| refus(ABSENTE))?;
    let lieu = sqlite(db.clone(), move |db| {
        Ok(situer(&*db.reader()?, compte, cle)?)
    })
    .await?
    .ok_or_else(|| refus(ABSENTE))?;
    let source = lecteur
        .contenu(compte, cle, &lieu.chemin)
        .await
        .map_err(|_| refus(INJOIGNABLE))?
        .ok_or_else(|| refus(ABSENTE))?;
    let brouillon = sqlite(db, move |db| {
        stockage::preparer(
            db,
            compte,
            &id,
            (genre, &action),
            (&message, &lieu),
            &source,
        )
    })
    .await?
    .ok_or_else(|| refus(OCCUPE))?;
    lecteur.appliquer(compte);
    Ok(Json(brouillon))
}
