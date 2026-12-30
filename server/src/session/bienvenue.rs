//! Première connexion et lettres internes de Pli, sans envoi ni décision de tri IMAP.
use super::*;
use rusqlite::{Connection, params};
use serde::Serialize;

#[derive(Debug, Serialize)]
pub(super) struct Lettre {
    sujet: String,
    // L'absence de date désigne la visite en attente, avant le choix Oui / Non.
    recu: Option<i64>,
    lecture: Option<i64>,
}

pub(super) fn lettres(db: &Connection, compte: i64) -> rusqlite::Result<Vec<Lettre>> {
    db.prepare_cached(
        "SELECT topic,received_at,read_at FROM welcome_letters
         WHERE account_id=?1 AND NOT dismissed ORDER BY rowid",
    )?
    .query_map([compte], |r| {
        Ok(Lettre {
            sujet: r.get(0)?,
            recu: r.get(1)?,
            lecture: r.get(2)?,
        })
    })?
    .collect()
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub(super) enum Geste {
    Passer,
    Accepter,
    Lire { sujet: String },
    NonLue { sujet: String },
    Retirer { sujet: String },
}

fn appliquer(db: &Connection, compte: i64, geste: Geste) -> rusqlite::Result<Vec<Lettre>> {
    // Ces gestes sont idempotents. Un autre onglet peut déjà avoir tranché.
    match geste {
        Geste::Passer => db.execute(
            "DELETE FROM welcome_letters WHERE account_id=?1 AND received_at IS NULL",
            [compte],
        ),
        Geste::Accepter => db.execute(
            "UPDATE welcome_letters SET received_at=unixepoch()
             WHERE account_id=?1 AND received_at IS NULL",
            [compte],
        ),
        Geste::Lire { sujet } => db.execute(
            "UPDATE welcome_letters SET read_at=unixepoch()
             WHERE account_id=?1 AND topic=?2 AND received_at IS NOT NULL AND read_at IS NULL AND NOT dismissed",
            params![compte,sujet],
        ),
        Geste::NonLue { sujet } => db.execute(
            "UPDATE welcome_letters SET read_at=NULL WHERE account_id=?1 AND topic=?2",
            params![compte,sujet],
        ),
        Geste::Retirer { sujet } => db.execute(
            "UPDATE welcome_letters SET dismissed=1
             WHERE account_id=?1 AND topic=?2 AND received_at IS NOT NULL",
            params![compte,sujet],
        ),
    }?;
    lettres(db, compte)
}

pub(super) async fn agir(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Json(geste): Json<Geste>,
) -> Result<Json<Vec<Lettre>>, ApiError> {
    database(&db, move |db| {
        Ok(appliquer(&*db.writer()?, compte.account_id, geste)?)
    })
    .await
    .map(Json)
}

#[cfg(test)]
mod tests;
