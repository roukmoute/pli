//! Du brouillon à un reçu d’envoi consultable par son seul compte.

mod contenu;
mod file;
mod issue;
#[cfg(test)]
mod tests;
mod traitement;
pub(crate) use issue::{Echec, Etape, Issue, Reponse};
pub(crate) use traitement::{
    Travail, classer, conclure, differer, donnees_envoyees, envois_a_reprendre, prochain,
    reprendre, reserver_copie, reserver_verification, retrouve, tentative,
};

use crate::{
    db::Database,
    http::{ApiError, api_error},
    lecture::sqlite,
    operations::identifiant,
    session::CompteAuthentifie,
    sync::Lecteur,
};
use axum::{
    Extension, Json, Router,
    extract::{Path, State, rejection::JsonRejection},
    http::StatusCode,
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use std::sync::Arc;

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Demande {
    operation: String,
    version_attendue: u32,
    #[serde(default)]
    confirmer_sans_objet: bool,
}

#[derive(Debug, Serialize)]
pub(crate) struct Recu {
    pub id: String,
    pub etat: String,
    /// Réponse du relais à chaque destinataire, une fois la tentative faite.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub destinataires: Vec<Reponse>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub echec: Option<String>,
    /// Heure Unix du prochain essai d’un envoi ajourné.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prochain_essai: Option<i64>,
}

impl Recu {
    pub(crate) fn nouveau(id: String, etat: String) -> Self {
        Self {
            id,
            etat,
            destinataires: Vec::new(),
            echec: None,
            prochain_essai: None,
        }
    }
}

/// Ligne de la liste des envois.
#[derive(Debug, Serialize)]
pub(crate) struct Envoi {
    #[serde(flatten)]
    pub recu: Recu,
    pub objet: String,
    pub date: i64,
    /// Destinataires prévus, tant que le relais ne les a pas tous classés.
    pub adresses: Vec<String>,
}

#[derive(Debug, PartialEq)]
enum Obstacle {
    Absent,
    Identite,
    Destinataires,
    Objet,
    Pieces,
    Version,
    Occupe,
    Cle,
}

impl Obstacle {
    fn reponse(&self) -> ApiError {
        use StatusCode as S;
        let (statut, code, message) = match self {
            Self::Absent => (
                S::NOT_FOUND,
                "brouillon_introuvable",
                "Ce brouillon est introuvable.",
            ),
            Self::Identite => (
                S::UNPROCESSABLE_ENTITY,
                "identite_invalide",
                "L’identité d’envoi ne correspond pas au compte.",
            ),
            Self::Destinataires => (
                S::UNPROCESSABLE_ENTITY,
                "destinataires_invalides",
                "Indiquez au moins un destinataire et vérifiez chaque adresse.",
            ),
            Self::Objet => (
                S::UNPROCESSABLE_ENTITY,
                "objet_vide",
                "Envoyer ce message sans objet ?",
            ),
            Self::Pieces => (
                S::UNPROCESSABLE_ENTITY,
                "pieces_indisponibles",
                "Une pièce jointe est incomplète ou indisponible.",
            ),
            Self::Version => (
                S::CONFLICT,
                "version_envoi_perimee",
                "Le brouillon a changé. Relisez-le avant l’envoi.",
            ),
            Self::Occupe => (
                S::CONFLICT,
                "envoi_en_cours",
                "Un envoi est déjà en cours pour ce brouillon.",
            ),
            Self::Cle => (
                S::CONFLICT,
                "operation_utilisee",
                "Cette opération désigne déjà un autre envoi.",
            ),
        };
        api_error(statut, code, message)
    }
}

pub(super) fn router() -> Router<Arc<Database>> {
    Router::new()
        .route("/v1/drafts/{id}/send", post(envoyer))
        .route("/v1/sends", get(liste))
        .route("/v1/sends/{id}", get(lire))
        .route("/v1/sends/{id}/confirm", post(confirmer))
        .route("/v1/sends/{id}/retry", post(renvoyer))
}

fn introuvable() -> ApiError {
    api_error(
        StatusCode::NOT_FOUND,
        "envoi_introuvable",
        "Cet envoi est introuvable.",
    )
}

#[derive(Serialize)]
struct Liste {
    envois: Vec<Envoi>,
}

async fn liste(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
) -> Result<Json<Liste>, ApiError> {
    let envois = sqlite(db, move |db| {
        Ok(file::liste(&*db.reader()?, compte.account_id)?)
    })
    .await?;
    Ok(Json(Liste { envois }))
}

// Une décision sur un envoi à vérifier réveille la file, qui le classe ou le renvoie.
async fn decider(
    compte: CompteAuthentifie,
    db: Arc<Database>,
    lecteur: Lecteur,
    id: String,
    renvoyer: bool,
) -> Result<Json<Recu>, ApiError> {
    let numero = compte.account_id;
    let recu = sqlite(db, move |db| file::decider(db, numero, &id, renvoyer))
        .await?
        .ok_or_else(introuvable)?;
    lecteur.appliquer(numero);
    Ok(Json(recu))
}

async fn confirmer(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Extension(lecteur): Extension<Lecteur>,
    Path(id): Path<String>,
) -> Result<Json<Recu>, ApiError> {
    decider(compte, db, lecteur, id, false).await
}

async fn renvoyer(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Extension(lecteur): Extension<Lecteur>,
    Path(id): Path<String>,
) -> Result<Json<Recu>, ApiError> {
    decider(compte, db, lecteur, id, true).await
}

async fn envoyer(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Extension(lecteur): Extension<Lecteur>,
    Path(id): Path<String>,
    entree: Result<Json<Demande>, JsonRejection>,
) -> Result<(StatusCode, Json<Recu>), ApiError> {
    let invalide = || {
        api_error(
            StatusCode::BAD_REQUEST,
            "envoi_invalide",
            "Demande d’envoi invalide.",
        )
    };
    let Json(demande) = entree.map_err(|_| invalide())?;
    if !identifiant(&demande.operation) || !identifiant(&id) {
        return Err(invalide());
    }
    let numero = compte.account_id;
    let inscrire = |source| {
        let (adresse, id, demande) = (compte.address.clone(), id.clone(), demande.clone());
        sqlite(db.clone(), move |db| {
            file::inscrire(db, numero, &id, &adresse, &demande, source)
        })
    };
    let mut issue = inscrire(None).await?;
    if let file::Issue::Source(cle, chemin) = issue {
        let source = lecteur
            .contenu(numero, cle, &chemin)
            .await
            .ok()
            .flatten()
            .ok_or_else(|| Obstacle::Pieces.reponse())?;
        issue = inscrire(Some(source)).await?;
    }
    match issue {
        file::Issue::EnFile(recu) => {
            lecteur.appliquer(numero);
            Ok((StatusCode::ACCEPTED, Json(recu)))
        }
        file::Issue::Refus(obstacle) => Err(obstacle.reponse()),
        file::Issue::Source(..) => Err(Obstacle::Pieces.reponse()),
    }
}

/// Le reçu. Consulter un envoi à vérifier relance sa recherche dans Envoyés.
async fn lire(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Extension(lecteur): Extension<Lecteur>,
    Path(id): Path<String>,
) -> Result<Json<Recu>, ApiError> {
    let numero = compte.account_id;
    let recu = sqlite(db, move |db| Ok(file::lire(&*db.reader()?, numero, &id)?))
        .await?
        .ok_or_else(introuvable)?;
    if recu.etat == "incertain" {
        lecteur.appliquer(numero);
    }
    Ok(Json(recu))
}
