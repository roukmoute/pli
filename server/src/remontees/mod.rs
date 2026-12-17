//! Fils qui remontent en tête de la Réception sans réponse, comme le « Bubble Up » de HEY.
//! L’envoi retient la date ; la lecture tranche : une lettre partie sans réponse remonte à
//! l’échéance, une réponse ou un envoi qui n’est pas parti l’annule.
pub(crate) mod stockage;
#[cfg(test)]
mod tests;

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{Path, State, rejection::PathRejection},
    http::StatusCode,
    routing::{delete, get},
};

use crate::{
    db::Database,
    horloge::maintenant,
    http::{ApiError, api_error},
    lecture::sqlite,
    session::CompteAuthentifie,
};
use stockage::Remontees;

/// Plus lointaine date de remontée acceptée, en secondes après l’envoi.
pub(crate) const HORIZON: i64 = 366 * 86_400;

pub(crate) fn router() -> Router<Arc<Database>> {
    Router::new()
        .route("/v1/bubble-ups", get(lister))
        .route("/v1/bubble-ups/{id}", delete(retirer))
}

/// Une date de remontée se place après l’envoi, dans l’année.
pub(crate) fn date_lisible(date: Option<i64>, maintenant: i64) -> bool {
    date.is_none_or(|d| d > maintenant && d <= maintenant + HORIZON)
}

async fn lister(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
) -> Result<Json<Remontees>, ApiError> {
    let compte = compte.account_id;
    sqlite(db, move |db| {
        Ok(stockage::lister(&*db.writer()?, compte, maintenant())?)
    })
    .await
    .map(Json)
}

async fn retirer(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    chemin: Result<Path<String>, PathRejection>,
) -> Result<StatusCode, ApiError> {
    let Ok(Path(id)) = chemin else {
        return Err(api_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "remontee_invalide",
            "Remontée invalide.",
        ));
    };
    let compte = compte.account_id;
    sqlite(db, move |db| {
        Ok(stockage::retirer(&*db.writer()?, compte, &id)?)
    })
    .await
    .map(|()| StatusCode::NO_CONTENT)
}
