//! Le compte provient du contrôle de session, jamais du corps de la requête.
use crate::{
    db::Database,
    http::{ApiError, api_error},
    lecture::sqlite,
    session::CompteAuthentifie,
};
use axum::http::StatusCode;
use axum::{
    Json,
    extract::{State, rejection::JsonRejection},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::sync::Arc;

const MESSAGE_MAX: usize = 65_536;

#[derive(Deserialize, Serialize)]
pub(super) struct Reglage {
    message: String,
    #[serde(default = "activer")]
    active: bool,
    #[serde(default)]
    nouveaux: bool,
    debut: Option<i64>,
    fin: Option<i64>,
}

// Un PUT des anciennes versions demandait toujours l’activation.
fn activer() -> bool {
    true
}

fn etat(db: &Connection, compte: i64) -> rusqlite::Result<Json<Value>> {
    let reponse = db.query_row(
        "SELECT message,enabled,include_pending,starts_at,ends_at FROM away_settings WHERE account_id=?1",
        [compte],
        |r| Ok(Reglage {message:r.get(0)?,active:r.get(1)?,nouveaux:r.get(2)?,debut:r.get(3)?,fin:r.get(4)?})
    ).optional()?;
    Ok(Json(json!({"acces":true,"relu":true,"reponse":reponse})))
}

pub(super) async fn lire(
    State(db): State<Arc<Database>>,
    compte: CompteAuthentifie,
) -> Result<Json<Value>, ApiError> {
    sqlite(db, move |db| Ok(etat(&*db.reader()?, compte.account_id)?)).await
}

fn valable(r: &Reglage) -> bool {
    !r.message.is_empty()
        && r.message.chars().count() <= MESSAGE_MAX
        && !r.message.contains('\0')
        && [r.debut, r.fin].into_iter().flatten().all(|t| t >= 0)
        && r.debut.zip(r.fin).is_none_or(|(a, b)| a < b)
}

pub(super) async fn regler(
    State(db): State<Arc<Database>>,
    compte: CompteAuthentifie,
    corps: Result<Json<Reglage>, JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    let invalide = || {
        api_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "requete_invalide",
            "Indiquez un message de 65 536 caractères au plus et une fin après le début.",
        )
    };
    let Json(mut r) = corps.map_err(|_| invalide())?;
    r.message = r.message.trim().to_owned();
    if !valable(&r) {
        return Err(invalide());
    }
    ecrire(db, compte.account_id, Some(r)).await
}

pub(super) async fn arreter(
    State(db): State<Arc<Database>>,
    compte: CompteAuthentifie,
) -> Result<Json<Value>, ApiError> {
    ecrire(db, compte.account_id, None).await
}

async fn ecrire(
    db: Arc<Database>,
    compte: i64,
    demande: Option<Reglage>,
) -> Result<Json<Value>, ApiError> {
    sqlite(db, move |db| {
        let mut garde = db.writer()?;
        let tx = garde.transaction()?;
        let modifications = if let Some(r) = demande {
            tx.execute(
                "INSERT INTO away_settings(account_id,enabled,enabled_at,message,include_pending,starts_at,ends_at)
                 VALUES(?1,?2,unixepoch(),?3,?4,?5,?6)
                 ON CONFLICT(account_id) DO UPDATE SET enabled=excluded.enabled,
                 enabled_at=CASE WHEN enabled AND (ends_at IS NULL OR ends_at>unixepoch())
                    THEN enabled_at ELSE unixepoch() END,
                 message=excluded.message,include_pending=excluded.include_pending,
                 starts_at=excluded.starts_at,ends_at=excluded.ends_at
                 WHERE (enabled,message,include_pending,starts_at,ends_at) IS NOT
                  (excluded.enabled,excluded.message,excluded.include_pending,excluded.starts_at,excluded.ends_at)",
                params![compte,r.active,r.message,r.nouveaux,r.debut,r.fin])?
        } else {
            tx.execute("UPDATE away_settings SET enabled=0 WHERE account_id=?1 AND enabled",[compte])?
        };
        if modifications != 0 {
            // Un texte remplacé ne doit pas repartir après un refus temporaire.
            tx.execute("UPDATE outbox SET state='annule',cancelled_at=unixepoch(),mime=NULL
                    WHERE account_id=?1 AND automatic AND (state='en_attente' OR (state='tentative' AND NOT data_sent))", [compte])?;
        }
        let resultat = etat(&tx, compte)?;
        tx.commit()?;
        Ok(resultat)
    }).await
}
