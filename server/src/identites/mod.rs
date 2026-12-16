//! Identités d’envoi et préférences de rédaction du compte actif. Chaque boîte reçoit à
//! son rattachement une identité par défaut, à son adresse ; l’utilisateur en règle le nom
//! affiché et la signature. Un nouveau brouillon prend l’identité par défaut et sa
//! signature ; un brouillon existant garde l’identité et le nom qu’il a pris.
pub(crate) mod stockage;
#[cfg(test)]
mod tests;

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{
        Path, State,
        rejection::{JsonRejection, PathRejection},
    },
    http::StatusCode,
    routing::{get, put},
};
use serde::{Deserialize, Serialize};

use crate::{
    db::Database,
    http::{ApiError, api_error},
    lecture::{assainir_redaction, sqlite},
    session::CompteAuthentifie,
};
pub(crate) use stockage::{DELAI_PAR_DEFAUT, Format, Identite, Preferences, Signature};

/// Longueur maximale d’un nom affiché, en caractères.
const NOM_MAX: usize = 100;
/// Longueur maximale du texte d’une signature, en caractères.
const SIGNATURE_MAX: usize = 4_000;
/// Taille maximale du HTML d’une signature avant assainissement, en octets.
const SIGNATURE_HTML_MAX: usize = 20_000;

pub(crate) fn router() -> Router<Arc<Database>> {
    Router::new()
        .route("/v1/identities", get(lister))
        .route("/v1/identities/{id}", put(modifier))
        .route("/v1/compose-preferences", get(preferences).put(regler))
}

fn invalide() -> ApiError {
    api_error(
        StatusCode::UNPROCESSABLE_ENTITY,
        "reglage_invalide",
        "Réglage de rédaction invalide.",
    )
}

#[derive(Serialize)]
struct Liste {
    identites: Vec<Identite>,
}

async fn lister(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
) -> Result<Json<Liste>, ApiError> {
    let compte = compte.account_id;
    let identites = sqlite(db, move |db| stockage::lister(&*db.reader()?, compte)).await?;
    Ok(Json(Liste { identites }))
}

#[derive(Deserialize)]
struct Modification {
    nom: String,
    signature: Signature,
}

// Un nom affiché part dans l’en-tête From : il tient sur une ligne.
fn nom_valide(nom: &str) -> bool {
    nom.chars().count() <= NOM_MAX && !nom.chars().any(char::is_control)
}

fn signature_valide(signature: &Signature) -> bool {
    signature.texte.chars().count() <= SIGNATURE_MAX
        && !signature
            .texte
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
        && signature.html.len() <= SIGNATURE_HTML_MAX
}

async fn modifier(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    chemin: Result<Path<i64>, PathRejection>,
    entree: Result<Json<Modification>, JsonRejection>,
) -> Result<Json<Identite>, ApiError> {
    let (Ok(Path(id)), Ok(Json(modification))) = (chemin, entree) else {
        return Err(invalide());
    };
    let nom = modification.nom.trim().to_owned();
    if !nom_valide(&nom) || !signature_valide(&modification.signature) {
        return Err(invalide());
    }
    let signature = Signature {
        texte: modification.signature.texte.replace("\r\n", "\n"),
        html: assainir_redaction(&modification.signature.html),
    };
    let compte = compte.account_id;
    sqlite(db, move |db| {
        stockage::modifier(db, compte, id, &nom, &signature)
    })
    .await?
    .map(Json)
    .ok_or_else(|| {
        api_error(
            StatusCode::NOT_FOUND,
            "identite_introuvable",
            "Identité introuvable.",
        )
    })
}

async fn preferences(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
) -> Result<Json<Preferences>, ApiError> {
    let compte = compte.account_id;
    sqlite(db, move |db| stockage::preferences(&*db.reader()?, compte))
        .await
        .map(Json)
}

async fn regler(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    entree: Result<Json<Preferences>, JsonRejection>,
) -> Result<Json<Preferences>, ApiError> {
    let Json(preferences) = entree
        .ok()
        .filter(|Json(p)| stockage::DELAIS_ANNULATION.contains(&p.delai_annulation))
        .ok_or_else(invalide)?;
    let compte = compte.account_id;
    sqlite(db, move |db| {
        stockage::regler(db, compte, preferences)?;
        stockage::preferences(&*db.reader()?, compte)
    })
    .await
    .map(Json)
}
