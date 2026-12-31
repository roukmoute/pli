//! Extraits en texte brut. Chaque lecture retrouve le fil et l'expéditeur actuels
//! dans les lettres que la boîte peut ouvrir, jamais dans des métadonnées du client.
#[cfg(test)]
mod tests;

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::{delete, get},
};
use rusqlite::params;
use serde::{Deserialize, Serialize};

use crate::{
    db::Database,
    http::{ApiError, api_error},
    lecture::{Cle, sqlite},
    session::CompteAuthentifie,
};

pub(crate) fn router() -> Router<Arc<Database>> {
    Router::new()
        .route("/v1/clips", get(lister).post(creer))
        .route("/v1/clips/{id}", delete(retirer))
}

#[derive(Serialize)]
struct Clip {
    id: i64,
    fil: String,
    message: String,
    nom: Option<String>,
    adresse: Option<String>,
    objet: String,
    texte: String,
}

async fn lister(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
) -> Result<Json<Vec<Clip>>, ApiError> {
    sqlite(db, move |db| {
        let lecteur = db.reader()?;
        let mut requete = lecteur.prepare_cached(
            "SELECT c.id,m.thread_id,printf('%d-%d-%d',c.folder_id,c.uidvalidity,c.uid),
                    coalesce(p.name,m.sender_name),m.sender_address,m.subject,c.excerpt
             FROM clips c JOIN readable_messages m USING(account_id,folder_id,uidvalidity,uid)
             LEFT JOIN person_settings p ON p.account_id=c.account_id AND p.address=m.sender_address
             WHERE c.account_id=?1 ORDER BY c.id DESC",
        )?;
        let lignes = requete.query_map([compte.account_id], |r| {
            Ok(Clip {
                id: r.get(0)?,
                fil: r.get(1)?,
                message: r.get(2)?,
                nom: r.get(3)?,
                adresse: r.get(4)?,
                objet: r.get(5)?,
                texte: r.get(6)?,
            })
        })?;
        Ok(Json(lignes.collect::<rusqlite::Result<_>>()?))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Selection {
    message: String,
    texte: String,
}

fn absent() -> ApiError {
    api_error(
        StatusCode::NOT_FOUND,
        "clip_introuvable",
        "Le clip ou sa lettre est introuvable.",
    )
}

async fn creer(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Json(selection): Json<Selection>,
) -> Result<StatusCode, ApiError> {
    let cle = Cle::lire(&selection.message).ok_or_else(absent)?;
    let texte = selection.texte.trim();
    if texte.is_empty() || texte.len() > 16_384 {
        return Err(api_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "extrait_invalide",
            "Sélectionnez un extrait de 16 Kio au maximum.",
        ));
    }
    let ajout = sqlite(db, move |db| {
        Ok(db.writer()?.execute(
            "INSERT INTO clips(account_id,folder_id,uidvalidity,uid,excerpt)
             SELECT account_id,folder_id,uidvalidity,uid,?5 FROM readable_messages
             WHERE (account_id,folder_id,uidvalidity,uid)=(?1,?2,?3,?4)",
            params![
                compte.account_id,
                cle.dossier,
                cle.generation,
                cle.uid,
                selection.texte.trim()
            ],
        )?)
    })
    .await?;
    if ajout == 0 {
        return Err(absent());
    }
    Ok(StatusCode::CREATED)
}

async fn retirer(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Path(id): Path<i64>,
) -> Result<StatusCode, ApiError> {
    let retrait = sqlite(db, move |db| {
        Ok(db.writer()?.execute(
            "DELETE FROM clips WHERE account_id=?1 AND id=?2",
            params![compte.account_id, id],
        )?)
    })
    .await?;
    if retrait == 0 {
        return Err(absent());
    }
    Ok(StatusCode::NO_CONTENT)
}
