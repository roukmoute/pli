//! Formation au tri du courrier, comme celle de HEY. Le navigateur la mène avec des lettres
//! d’exemple ; le service retient seulement qu’une boîte l’a terminée, pour ne plus la
//! proposer en tête de la Réception.
#[cfg(test)]
mod tests;

use std::sync::Arc;

use axum::{Json, Router, extract::State, http::StatusCode, routing::get};
use rusqlite::{Connection, params};
use serde::Serialize;

use crate::{
    db::Database, horloge::maintenant, http::ApiError, lecture::sqlite, session::CompteAuthentifie,
};

#[derive(Debug, PartialEq, Serialize)]
pub(crate) struct Etat {
    pub terminee: bool,
}

pub(crate) fn router() -> Router<Arc<Database>> {
    Router::new().route("/v1/training", get(lire).post(terminer))
}

pub(crate) fn etat(db: &Connection, compte: i64) -> rusqlite::Result<Etat> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM training_completions WHERE account_id=?1)",
        [compte],
        |r| {
            Ok(Etat {
                terminee: r.get(0)?,
            })
        },
    )
}

/// Une formation terminée le reste : la relancer ne la fait pas reproposer.
pub(crate) fn marquer(db: &Connection, compte: i64, quand: i64) -> rusqlite::Result<()> {
    db.execute(
        "INSERT OR IGNORE INTO training_completions VALUES(?1,?2)",
        params![compte, quand],
    )?;
    Ok(())
}

async fn lire(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
) -> Result<Json<Etat>, ApiError> {
    let compte = compte.account_id;
    sqlite(db, move |db| Ok(etat(&*db.reader()?, compte)?))
        .await
        .map(Json)
}

async fn terminer(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
) -> Result<StatusCode, ApiError> {
    let compte = compte.account_id;
    sqlite(db, move |db| {
        Ok(marquer(&*db.writer()?, compte, maintenant())?)
    })
    .await
    .map(|()| StatusCode::NO_CONTENT)
}
