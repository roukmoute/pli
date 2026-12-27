//! Suggestions de destinataires : les adresses que le relais SMTP a déjà acceptées pour un
//! envoi du compte actif, trouvées par début de mot dans leur nom ou leur adresse, les
//! plus souvent puis les plus récemment écrites d’abord.
mod personnes;
#[cfg(test)]
mod tests;

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{Query, State, rejection::QueryRejection},
    http::StatusCode,
    routing::get,
};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};

use crate::{
    db::Database,
    http::{ApiError, api_error, unavailable},
    session::CompteAuthentifie,
};

/// Suggestions servies quand la requête ne précise pas `taille`.
const TAILLE: usize = 8;
const TAILLES: std::ops::RangeInclusive<usize> = 1..=20;
/// Longueur d’une saisie, en caractères.
const LONGUEUR_MAX: usize = 128;

pub(crate) fn router() -> Router<Arc<Database>> {
    personnes::router().route("/v1/recipients/suggest", get(suggerer))
}

#[derive(Deserialize)]
struct Parametres {
    q: String,
    taille: Option<usize>,
}

#[derive(Serialize)]
struct Suggestion {
    adresse: String,
    nom: Option<String>,
    envois: i64,
}

#[derive(Serialize)]
struct Suggestions {
    requete: String,
    suggestions: Vec<Suggestion>,
}

/// Expression FTS5 d’une saisie : chacun de ses mots trouve les mots qui commencent ainsi
/// dans le nom ou l’adresse, dans le segment du compte. Sans mot, rien ne se cherche.
fn expression(compte: i64, saisie: &str) -> Option<String> {
    let mots = saisie
        .split(|c: char| !c.is_alphanumeric())
        .filter(|mot| !mot.is_empty())
        .map(|mot| format!("\"{mot}\"*"))
        .collect::<Vec<_>>();
    (!mots.is_empty()).then(|| {
        format!(
            "account:\"{compte}\" AND {{name address}}:({})",
            mots.join(" ")
        )
    })
}

fn lire(
    db: &Connection,
    compte: i64,
    expression: &str,
    taille: usize,
) -> rusqlite::Result<Vec<Suggestion>> {
    db.prepare_cached(
        "SELECT r.address,coalesce(p.name,r.name),r.sent_count FROM sent_recipient_search s
         CROSS JOIN sent_recipients r ON r.rowid=s.rowid
         LEFT JOIN person_addresses a ON a.account_id=r.account_id AND a.address=r.address
         LEFT JOIN person_cards p ON p.account_id=a.account_id AND p.owner=a.owner
         WHERE sent_recipient_search MATCH ?1 AND r.account_id=?2 AND p.hidden IS NOT 1
         ORDER BY r.sent_count DESC,r.last_sent DESC,r.address LIMIT ?3",
    )?
    .query_map(params![expression, compte, taille as i64], |r| {
        Ok(Suggestion {
            adresse: r.get(0)?,
            nom: r.get(1)?,
            envois: r.get(2)?,
        })
    })?
    .collect()
}

async fn suggerer(
    account: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    parametres: Result<Query<Parametres>, QueryRejection>,
) -> Result<Json<Suggestions>, ApiError> {
    let invalide = || {
        api_error(
            StatusCode::BAD_REQUEST,
            "suggestion_invalide",
            "Saisie ou taille de suggestion invalide.",
        )
    };
    let Query(parametres) = parametres.map_err(|_| invalide())?;
    let requete = parametres.q.trim().to_owned();
    let taille = parametres.taille.unwrap_or(TAILLE);
    let compte = account.account_id;
    let expression = expression(compte, &requete)
        .filter(|_| requete.chars().count() <= LONGUEUR_MAX && TAILLES.contains(&taille))
        .ok_or_else(invalide)?;
    let suggestions = tokio::task::spawn_blocking(move || -> Result<_, crate::Error> {
        Ok(lire(&*db.reader()?, compte, &expression, taille)?)
    })
    .await
    .map_err(unavailable)?
    .map_err(unavailable)?;
    Ok(Json(Suggestions {
        requete,
        suggestions,
    }))
}
