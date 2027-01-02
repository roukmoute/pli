use std::{collections::BTreeMap, sync::Arc};

use axum::{
    Json,
    extract::{Path, State},
};
use rusqlite::{Connection, params};
use serde::Serialize;

use crate::{Error, db::Database, http::ApiError, lecture::sqlite, session::CompteAuthentifie};

#[derive(Serialize)]
pub(super) struct Workflow {
    id: i64,
    nom: String,
    etapes: Vec<Etape>,
}
#[derive(Serialize)]
struct Etape {
    id: i64,
    nom: String,
    fils: Vec<String>,
}

// Le menu et les pastilles n'ont besoin que des identifiants. Les objets des
// messages ne sont chargés qu'à l'ouverture du tableau correspondant.
pub(super) fn catalogue(db: &Connection, compte: i64) -> Result<Vec<Workflow>, Error> {
    let mut liste = BTreeMap::new();
    let mut colonnes = db.prepare_cached(
        "SELECT w.id,w.name,s.id,s.name,
            (SELECT json_group_array(t.thread_id) FROM workflow_threads t
             WHERE t.account_id=w.account_id AND t.workflow_id=w.id AND t.stage_id=s.id
             AND EXISTS (SELECT 1 FROM readable_messages m
                         WHERE m.account_id=t.account_id AND m.thread_id=t.thread_id))
         FROM workflows w JOIN workflow_stages s ON s.account_id=w.account_id AND s.workflow_id=w.id
         WHERE w.account_id=?1 ORDER BY w.id,s.id",
    )?;
    let mut lignes = colonnes.query([compte])?;
    while let Some(r) = lignes.next()? {
        let id = r.get(0)?;
        let tableau = liste.entry(id).or_insert(Workflow {
            id,
            nom: r.get(1)?,
            etapes: vec![],
        });
        tableau.etapes.push(Etape {
            id: r.get(2)?,
            nom: r.get(3)?,
            fils: serde_json::from_str(r.get_ref(4)?.as_str()?)?,
        });
    }
    Ok(liste.into_values().collect())
}

pub(super) async fn lister(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
) -> Result<Json<Vec<Workflow>>, ApiError> {
    sqlite(db, move |db| {
        let lecteur = db.reader()?;
        Ok(Json(catalogue(&lecteur, compte.account_id)?))
    })
    .await
}

#[derive(Serialize)]
pub(super) struct Carte {
    fil: String,
    objet: String,
    nom: Option<String>,
    nombre: i64,
}

pub(super) async fn cartes(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Path(id): Path<i64>,
) -> Result<Json<Vec<Carte>>, ApiError> {
    const CARTES: &str = "WITH lettres AS (
               SELECT t.thread_id,m.subject,coalesce(p.name,m.sender_name,m.sender_address) AS nom,
                      count(*) OVER (PARTITION BY t.thread_id) AS nombre,
                      row_number() OVER (PARTITION BY t.thread_id ORDER BY m.received_at DESC,
                          m.folder_id DESC,m.uidvalidity DESC,m.uid DESC) AS rang
               FROM workflow_threads t JOIN readable_messages m USING(account_id,thread_id)
               LEFT JOIN person_settings p ON p.account_id=t.account_id AND p.address=m.sender_address
               WHERE t.account_id=?1 AND t.workflow_id=?2
             ) SELECT thread_id,subject,nom,nombre FROM lettres WHERE rang=1 ORDER BY thread_id";
    sqlite(db, move |db| {
        let lecteur = db.reader()?;
        let mut requete = lecteur.prepare_cached(CARTES)?;
        let lignes = requete.query_map(params![compte.account_id, id], |r| {
            Ok(Carte {
                fil: r.get(0)?,
                objet: r.get(1)?,
                nom: r.get(2)?,
                nombre: r.get(3)?,
            })
        })?;
        Ok(Json(lignes.collect::<rusqlite::Result<_>>()?))
    })
    .await
}
