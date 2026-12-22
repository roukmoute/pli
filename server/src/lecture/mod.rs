mod corps;
mod indicateurs;
mod original;
mod pieces;
mod rendu;
mod stockage;

use std::sync::Arc;

use axum::{
    Extension, Json, Router,
    extract::{Path, Query, State},
    http::{StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde::{Deserialize, Serialize};

use crate::{
    Error,
    db::Database,
    http::{ApiError, api_error, unavailable},
    session::CompteAuthentifie,
    sync::{Lecteur, Priorite},
};
use corps::{Recu, Recuperations};
pub(crate) use indicateurs::{LU, enregistrer};
pub(crate) use rendu::{VERSION as VERSION_DU_RENDU, assainir_redaction, mime as type_de_partie};
pub(crate) use stockage::{Cle, Lieu, situer};

pub(crate) fn router(lecteur: Lecteur) -> Router<Arc<Database>> {
    Router::new()
        .route("/v1/threads/{id}", get(fil))
        .route("/v1/messages/{id}", get(contenu))
        .route("/v1/messages/{id}/open", post(ouvrir))
        .route("/v1/messages/{id}/reopen", post(relire))
        .route("/v1/messages/{id}/headers", get(original::entetes))
        .route("/v1/messages/{id}/eml", get(original::eml))
        .route("/v1/messages/{id}/images/{partie}", get(image))
        .route("/v1/messages/{id}/parts/{partie}", get(pieces::piece))
        .layer(Extension(lecteur))
        .layer(Extension(Recuperations::default()))
}

fn absent() -> ApiError {
    api_error(
        StatusCode::NOT_FOUND,
        "courrier_introuvable",
        "Ce courrier est introuvable.",
    )
}

pub(crate) async fn sqlite<T: Send + 'static>(
    db: Arc<Database>,
    action: impl FnOnce(&Database) -> Result<T, Error> + Send + 'static,
) -> Result<T, ApiError> {
    tokio::task::spawn_blocking(move || action(&db))
        .await
        .map_err(unavailable)?
        .map_err(unavailable)
}

async fn fil(
    account: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Path(id): Path<String>,
) -> Result<Json<Vec<stockage::Entete>>, ApiError> {
    let messages = sqlite(db, move |db| stockage::fil(db, account.account_id, id)).await?;
    if messages.is_empty() {
        return Err(absent());
    }
    Ok(Json(messages))
}

#[derive(Serialize)]
#[serde(tag = "etat", rename_all = "lowercase")]
enum Corps {
    Disponible {
        version: u32,
        contenu: rendu::Contenu,
    },
    Indisponible,
}

impl Corps {
    fn disponible(contenu: rendu::Contenu) -> Json<Self> {
        Json(Self::Disponible {
            version: rendu::VERSION,
            contenu,
        })
    }
}

/// Taille au-delà de laquelle une lettre n’est jamais préchargée : ses pièces lourdes
/// attendent que l’utilisateur l’ouvre.
const PRECHARGEMENT_MAX: i64 = 256 * 1024;

#[derive(Deserialize)]
struct Options {
    /// `1` pour un préchargement, qui passe après les lectures demandées.
    #[serde(default)]
    prechargement: u8,
}

async fn contenu(
    account: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Extension(lecteur): Extension<Lecteur>,
    Extension(recuperations): Extension<Recuperations>,
    Path(id): Path<String>,
    Query(options): Query<Options>,
) -> Result<Json<Corps>, ApiError> {
    let compte = account.account_id;
    let cle = Cle::lire(&id).ok_or_else(absent)?;
    let cible = sqlite(db.clone(), move |db| stockage::cible(db, compte, cle))
        .await?
        .ok_or_else(absent)?;
    if let Some(contenu) = cible.contenu {
        return Ok(Corps::disponible(contenu));
    }
    let priorite = if options.prechargement == 0 {
        Priorite::Lecture
    } else if cible.taille <= PRECHARGEMENT_MAX {
        Priorite::Prechargement
    } else {
        return Err(api_error(
            StatusCode::PAYLOAD_TOO_LARGE,
            "corps_trop_gros",
            "Ce courrier est trop gros pour être préchargé.",
        ));
    };
    let recu = recuperations.rejoindre(compte, cle, priorite, |commencee| {
        corps::recuperer(db, lecteur, compte, cle, cible.chemin, priorite, commencee)
    });
    match recu.await {
        Recu::Disponible(contenu) => Ok(Corps::disponible(contenu)),
        Recu::Indisponible => Ok(Json(Corps::Indisponible)),
        Recu::Absente => Err(absent()),
        Recu::Panne => Err(unavailable("Récupération du corps interrompue.")),
    }
}

// L’ordre des ouvertures est celui des gestes, même si deux serveurs IMAP
// confirment les lectures dans l’ordre inverse.
fn instant_lecture() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_micros() as i64)
}

/// Relire un message déjà lu ne nécessite aucun accès à la messagerie.
async fn relire(
    account: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Path(id): Path<String>,
) -> Result<Json<stockage::Lecture>, ApiError> {
    let cle = Cle::lire(&id).ok_or_else(absent)?;
    let instant = instant_lecture();
    sqlite(db, move |db| {
        stockage::confirmer(db, account.account_id, cle, instant, false)
    })
    .await?
    .map(Json)
    .ok_or_else(absent)
}

async fn ouvrir(
    account: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Extension(lecteur): Extension<Lecteur>,
    Path(id): Path<String>,
) -> Result<Json<stockage::Lecture>, ApiError> {
    let compte = account.account_id;
    let cle = Cle::lire(&id).ok_or_else(absent)?;
    let instant = instant_lecture();
    let _ecriture = lecteur.ecriture(compte).await;
    let chemin = sqlite(db.clone(), move |db| {
        Ok(stockage::chemin(&*db.reader()?, compte, cle)?)
    })
    .await?
    .ok_or_else(absent)?;
    let non_confirmee = |_| {
        api_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "lecture_non_confirmee",
            "La messagerie n’a pas confirmé la lecture.",
        )
    };
    // Les opérations plus anciennes passent d’abord : la lecture reste la dernière intention.
    lecteur.rattraper(compte).await.map_err(non_confirmee)?;
    let confirmations = lecteur
        .marquer(compte, cle.generation, &chemin, &[cle.uid], LU, true)
        .await
        .map_err(non_confirmee)?;
    if confirmations.get(&cle.uid) != Some(&true) {
        return Err(absent());
    }
    sqlite(db, move |db| {
        stockage::confirmer(db, compte, cle, instant, true)
    })
    .await?
    .map(Json)
    .ok_or_else(absent)
}

async fn image(
    account: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Path((id, partie)): Path<(String, u32)>,
) -> Result<Response, ApiError> {
    let cle = Cle::lire(&id).ok_or_else(absent)?;
    let (mime, octets) = sqlite(db, move |db| {
        stockage::image(db, account.account_id, cle, partie)
    })
    .await?
    .ok_or_else(absent)?;
    Ok((
        [
            (header::CONTENT_TYPE, mime.as_str()),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (
                header::CONTENT_SECURITY_POLICY,
                "default-src 'none'; sandbox",
            ),
        ],
        octets,
    )
        .into_response())
}
