//! Flux d’une boîte, comme The Feed de HEY. Le service retient la date de la visite
//! précédente, qui place la marque « Nouveau depuis votre dernière visite », et si la
//! présentation du Flux a déjà été vue.
#[cfg(test)]
mod tests;

use std::sync::Arc;

use axum::{Json, Router, extract::State, http::StatusCode, routing::post};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use crate::{
    db::Database, horloge::maintenant, http::ApiError, lecture::sqlite, session::CompteAuthentifie,
};

#[derive(Debug, PartialEq, Serialize)]
pub(crate) struct Visite {
    /// Visite précédente, en secondes ; absente à la première.
    pub precedente: Option<i64>,
    pub presentee: bool,
}

pub(crate) fn router() -> Router<Arc<Database>> {
    Router::new()
        .route("/v1/feed/visit", post(visiter))
        .route("/v1/feed/presentation", post(presenter))
}

/// Retient la visite et rend la précédente, avec la présentation déjà vue ou non.
pub(crate) fn visite(db: &Connection, compte: i64, quand: i64) -> rusqlite::Result<Visite> {
    let tx = db.unchecked_transaction()?;
    let avant = tx
        .query_row(
            "SELECT visited_at, presented_at IS NOT NULL FROM feed_states WHERE account_id=?1",
            [compte],
            |r| {
                Ok(Visite {
                    precedente: r.get(0)?,
                    presentee: r.get(1)?,
                })
            },
        )
        .optional()?;
    tx.execute(
        "INSERT INTO feed_states(account_id,visited_at) VALUES(?1,?2)
         ON CONFLICT(account_id) DO UPDATE SET visited_at=excluded.visited_at",
        params![compte, quand],
    )?;
    tx.commit()?;
    Ok(avant.unwrap_or(Visite {
        precedente: None,
        presentee: false,
    }))
}

/// Une présentation vue le reste, avec sa première date.
pub(crate) fn presentation(db: &Connection, compte: i64, quand: i64) -> rusqlite::Result<()> {
    db.execute(
        "INSERT INTO feed_states(account_id,presented_at) VALUES(?1,?2)
         ON CONFLICT(account_id) DO UPDATE SET presented_at=coalesce(presented_at,excluded.presented_at)",
        params![compte, quand],
    )?;
    Ok(())
}

async fn visiter(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
) -> Result<Json<Visite>, ApiError> {
    let compte = compte.account_id;
    sqlite(db, move |db| {
        Ok(visite(&*db.writer()?, compte, maintenant())?)
    })
    .await
    .map(Json)
}

async fn presenter(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
) -> Result<StatusCode, ApiError> {
    let compte = compte.account_id;
    sqlite(db, move |db| {
        Ok(presentation(&*db.writer()?, compte, maintenant())?)
    })
    .await
    .map(|()| StatusCode::NO_CONTENT)
}
