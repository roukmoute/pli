//! Liens de partage des fichiers de « Mes fichiers ». Le compte crée un lien pour un fichier,
//! avec une échéance, le liste et le révoque. Toute personne qui a le lien télécharge le
//! fichier sans session par `GET /p/{jeton}` tant qu’il est valable. Le jeton, long et
//! aléatoire, n’est gardé que haché et ne paraît dans aucun journal ; un jeton inconnu,
//! expiré ou révoqué répond 410, sans rien dire du fichier.
mod stockage;
#[cfg(test)]
mod tests;

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{Path, State, rejection::JsonRejection},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{delete, get},
};
use ring::{
    digest::{SHA256, digest},
    rand::{SecureRandom, SystemRandom},
};
use serde::Deserialize;
use serde_json::json;

use crate::{
    db::Database,
    http::{ApiError, api_error, unavailable},
    lecture::sqlite,
    mes_fichiers::{nouvel_identifiant, servir},
    session::CompteAuthentifie,
};
pub(crate) use stockage::Lien;

/// Durées qu’un lien peut avoir, en jours.
const DUREES: [i64; 4] = [1, 7, 30, 90];
/// Octets aléatoires d’un jeton, écrit en hexadécimal.
const OCTETS: usize = 32;

/// Les routes du compte : créer, lister et révoquer les liens d’un fichier.
pub(crate) fn router() -> Router<Arc<Database>> {
    Router::new()
        .route("/v1/files/{id}/links", get(lister).post(creer))
        .route("/v1/files/{id}/links/{lien}", delete(revoquer))
}

fn introuvable() -> ApiError {
    api_error(
        StatusCode::NOT_FOUND,
        "fichier_introuvable",
        "Ce fichier est introuvable.",
    )
}

/// L’empreinte d’un jeton, seule gardée en base.
fn empreinte(jeton: &str) -> Vec<u8> {
    digest(&SHA256, jeton.as_bytes()).as_ref().to_vec()
}

#[derive(Deserialize)]
struct Demande {
    /// Durée de validité, en jours.
    jours: i64,
}

/// Crée un lien vers le fichier ; la réponse porte le jeton, que Pli ne redonnera plus.
async fn creer(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Path(fichier): Path<String>,
    corps: Result<Json<Demande>, JsonRejection>,
) -> Result<Response, ApiError> {
    let jours = match corps {
        Ok(Json(Demande { jours })) if DUREES.contains(&jours) => jours,
        _ => {
            return Err(api_error(
                StatusCode::UNPROCESSABLE_ENTITY,
                "duree_invalide",
                "Un lien vaut 1, 7, 30 ou 90 jours.",
            ));
        }
    };
    let mut octets = [0u8; OCTETS];
    SystemRandom::new()
        .fill(&mut octets)
        .map_err(|_| unavailable("Aléa indisponible"))?;
    let jeton = hex::encode(octets);
    let id = nouvel_identifiant().map_err(unavailable)?;
    let compte = compte.account_id;
    let scelle = empreinte(&jeton);
    let lien = sqlite(db, move |db| {
        let ecrivain = db.writer()?;
        let Some(version) = stockage::version(&ecrivain, compte, &fichier)? else {
            return Ok(None);
        };
        let nouveau = stockage::Nouveau {
            id: &id,
            fichier: &fichier,
            version,
            empreinte: &scelle,
            duree: jours * 86_400,
        };
        Ok(Some(stockage::creer(&ecrivain, compte, &nouveau)?))
    })
    .await?
    .ok_or_else(introuvable)?;
    let corps = json!({
        "id": lien.id,
        "chemin": format!("/p/{jeton}"),
        "cree_a": lien.cree_a,
        "expire_a": lien.expire_a,
    });
    Ok((StatusCode::CREATED, Json(corps)).into_response())
}

/// Les liens encore valables du fichier, sans leur jeton.
async fn lister(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Path(fichier): Path<String>,
) -> Result<Json<Vec<Lien>>, ApiError> {
    let compte = compte.account_id;
    sqlite(db, move |db| {
        let lecteur = db.reader()?;
        if stockage::version(&lecteur, compte, &fichier)?.is_none() {
            return Ok(None);
        }
        Ok(Some(stockage::actifs(&lecteur, compte, &fichier)?))
    })
    .await?
    .map(Json)
    .ok_or_else(introuvable)
}

async fn revoquer(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Path((fichier, lien)): Path<(String, String)>,
) -> Result<StatusCode, ApiError> {
    let compte = compte.account_id;
    let revoque = sqlite(db, move |db| {
        Ok(stockage::revoquer(&*db.writer()?, compte, &fichier, &lien)?)
    })
    .await?;
    if revoque {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(api_error(
            StatusCode::NOT_FOUND,
            "lien_introuvable",
            "Ce lien est introuvable ou déjà révoqué.",
        ))
    }
}

/// Le refus de tout lien qui ne sert pas : la même réponse, quel qu’en soit le motif.
fn perime() -> Response {
    (
        StatusCode::GONE,
        [(axum::http::header::CACHE_CONTROL, "no-store")],
        Json(json!({
            "code": "lien_indisponible",
            "message": "Ce lien n’est plus valable.",
        })),
    )
        .into_response()
}

/// Un jeton bien formé : 64 chiffres hexadécimaux.
fn jeton_valable(jeton: &str) -> bool {
    jeton.len() == 2 * OCTETS && jeton.bytes().all(|o| o.is_ascii_hexdigit())
}

/// `GET /p/{jeton}` : le fichier du lien, sans session ; sinon 410.
pub(crate) async fn ouvrir(State(db): State<Arc<Database>>, Path(jeton): Path<String>) -> Response {
    if !jeton_valable(&jeton) {
        return perime();
    }
    let scelle = empreinte(&jeton);
    let base = db.clone();
    let fichier = sqlite(base, move |db| {
        Ok(stockage::ouvert(&*db.reader()?, &scelle)?)
    })
    .await;
    match fichier {
        Ok(Some(fichier)) => servir(&db, &fichier)
            .await
            .unwrap_or_else(IntoResponse::into_response),
        Ok(None) => perime(),
        Err(panne) => panne.into_response(),
    }
}
