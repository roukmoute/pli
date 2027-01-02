//! Les tableaux et les cartes sont locaux à la boîte. Aucun geste ne modifie
//! le contenu, le dossier ou les indicateurs IMAP d'un message.
mod lecture;
#[cfg(test)]
mod tests;

use std::sync::Arc;

use axum::{Json, Router, extract::State, http::StatusCode, routing::get};
use rusqlite::{Connection, params};
use serde::Deserialize;

use crate::{
    db::Database,
    http::{ApiError, api_error},
    lecture::sqlite,
    session::CompteAuthentifie,
};
use lecture::{Workflow, catalogue};

pub(crate) fn router() -> Router<Arc<Database>> {
    Router::new()
        .route("/v1/workflows", get(lecture::lister).post(modifier))
        .route("/v1/workflows/{id}", get(lecture::cartes))
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum Geste {
    Creer {
        nom: String,
        #[serde(default)]
        fils: Vec<String>,
    },
    Renommer {
        workflow: i64,
        nom: String,
    },
    Supprimer {
        workflow: i64,
    },
    AjouterEtape {
        workflow: i64,
        nom: String,
    },
    RenommerEtape {
        etape: i64,
        nom: String,
    },
    SupprimerEtape {
        etape: i64,
    },
    Classer {
        etape: i64,
        fils: Vec<String>,
    },
    Retirer {
        workflow: i64,
        fil: String,
    },
}

fn valide(geste: &Geste) -> bool {
    match geste {
        Geste::Creer { nom, .. }
        | Geste::Renommer { nom, .. }
        | Geste::AjouterEtape { nom, .. }
        | Geste::RenommerEtape { nom, .. } => {
            !nom.trim().is_empty()
                && nom.trim().chars().count() <= 100
                && !nom.trim().contains(char::is_control)
        }
        Geste::Classer { fils, .. } => !fils.is_empty(),
        _ => true,
    }
}

async fn modifier(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Json(geste): Json<Geste>,
) -> Result<Json<Vec<Workflow>>, ApiError> {
    if !valide(&geste) {
        return Err(api_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "workflow_invalide",
            "Vérifiez le nom ou la sélection.",
        ));
    }
    let id = compte.account_id;
    let resultat = sqlite(db, move |db| {
        let mut connexion = db.writer()?;
        let tx = connexion.transaction()?;
        if !appliquer(&tx, id, geste)? {
            return Ok(None);
        }
        let liste = catalogue(&tx, id)?;
        tx.commit()?;
        Ok(Some(Json(liste)))
    })
    .await?;
    resultat.ok_or_else(|| {
        api_error(
            StatusCode::CONFLICT,
            "workflow_indisponible",
            "Vérifiez le workflow, ses étapes et les fils de cette boîte.",
        )
    })
}

// Aucun classement partiel si un des fils n'est plus accessible.
fn classer(db: &Connection, compte: i64, etape: i64, fils: Vec<String>) -> rusqlite::Result<bool> {
    let mut ajout = db.prepare_cached(
        "INSERT INTO workflow_threads(account_id,workflow_id,stage_id,thread_id)
         SELECT s.account_id,s.workflow_id,s.id,?3 FROM workflow_stages s
         WHERE s.account_id=?1 AND s.id=?2 AND EXISTS(
             SELECT 1 FROM readable_messages WHERE account_id=?1 AND thread_id=?3)
         ON CONFLICT(account_id,workflow_id,thread_id) DO UPDATE SET stage_id=excluded.stage_id",
    )?;
    for fil in fils {
        if ajout.execute(params![compte, etape, fil])? == 0 {
            return Ok(false);
        }
    }
    Ok(true)
}

fn appliquer(db: &Connection, compte: i64, geste: Geste) -> rusqlite::Result<bool> {
    let n = match geste {
        Geste::Creer { nom, fils } => {
            db.execute(
                "INSERT INTO workflows(account_id,name) VALUES(?1,?2)",
                params![compte, nom.trim()],
            )?;
            db.execute(
                "INSERT INTO workflow_stages(account_id,workflow_id) VALUES(?1,?2)",
                params![compte, db.last_insert_rowid()],
            )?;
            return classer(db, compte, db.last_insert_rowid(), fils);
        }
        Geste::Renommer { workflow, nom } => db.execute(
            "UPDATE workflows SET name=?3 WHERE account_id=?1 AND id=?2",
            params![compte, workflow, nom.trim()],
        )?,
        Geste::Supprimer { workflow } => db.execute(
            "DELETE FROM workflows WHERE account_id=?1 AND id=?2",
            params![compte, workflow],
        )?,
        Geste::AjouterEtape { workflow, nom } => db.execute(
            "INSERT INTO workflow_stages(account_id,workflow_id,name)
             SELECT account_id,id,?3 FROM workflows WHERE account_id=?1 AND id=?2",
            params![compte, workflow, nom.trim()],
        )?,
        Geste::RenommerEtape { etape, nom } => db.execute(
            "UPDATE workflow_stages SET name=?3 WHERE account_id=?1 AND id=?2",
            params![compte, etape, nom.trim()],
        )?,
        Geste::SupprimerEtape { etape } => db.execute(
            "DELETE FROM workflow_stages AS s WHERE s.account_id=?1 AND s.id=?2 AND EXISTS(
                SELECT 1 FROM workflow_stages WHERE workflow_id=s.workflow_id AND id!=s.id)",
            params![compte, etape],
        )?,
        Geste::Classer { etape, fils } => return classer(db, compte, etape, fils),
        Geste::Retirer { workflow, fil } => db.execute(
            "DELETE FROM workflow_threads WHERE account_id=?1 AND workflow_id=?2 AND thread_id=?3",
            params![compte, workflow, fil],
        )?,
    };
    Ok(n != 0)
}
