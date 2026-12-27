//! Les préférences sont privées et rattachées à la boîte de la session.
//! Les adresses de correspondance ne deviennent jamais des identités d'envoi.
mod echanges;
mod stockage;

use super::{ApiError, Database, Json, Query, Router, State, StatusCode, api_error, get};
use crate::{
    lecture::{assainir_redaction, sqlite},
    session::CompteAuthentifie,
};
use axum::routing::put;
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::Arc;

pub(super) fn router() -> Router<Arc<Database>> {
    Router::new()
        .route("/v1/people/profile", get(fiche).put(enregistrer))
        .route("/v1/people/threads", get(echanges::lire))
        .route("/v1/people/delivery", put(trier))
}

#[derive(Deserialize)]
struct Recherche {
    adresse: String,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Profil {
    nom: String,
    principal: String,
    autre: String,
    photo: String,
    note: String,
    etiquette: String,
    grouper: bool,
    notifier: bool,
    masquer: bool,
}

#[derive(Deserialize)]
struct Edition {
    adresse: String,
    version: i64,
    profil: Profil,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Destination {
    Reception,
    Flux,
    Justificatifs,
    Refus,
}

#[derive(Deserialize)]
struct Livraison {
    adresse: String,
    revision: i64,
    destination: Destination,
}

fn invalide() -> ApiError {
    api_error(
        StatusCode::UNPROCESSABLE_ENTITY,
        "fiche_invalide",
        "Vérifiez les coordonnées, le libellé et la photo.",
    )
}
fn conflit() -> ApiError {
    api_error(
        StatusCode::CONFLICT,
        "fiche_modifiee",
        "La fiche a changé ou cette adresse appartient déjà à une autre fiche.",
    )
}

fn adresse(s: &str) -> Result<String, ApiError> {
    let a = s
        .trim()
        .parse::<lettre::Address>()
        .map_err(|_| invalide())?;
    if s.len() > 254 || s.chars().any(char::is_control) {
        return Err(invalide());
    }
    Ok(format!("{}@{}", a.user(), a.domain().to_ascii_lowercase()))
}

fn portrait(s: &str) -> bool {
    if s.is_empty() {
        return true;
    }
    let Some(jpeg) = s.strip_prefix("data:image/jpeg;base64,") else {
        return false;
    };
    jpeg.len() <= 32768
        && STANDARD
            .decode(jpeg)
            .is_ok_and(|bytes| bytes.starts_with(&[0xff, 0xd8, 0xff]))
}

impl Profil {
    fn verifier(&mut self) -> Result<(), ApiError> {
        self.principal = adresse(&self.principal)?;
        if !self.autre.is_empty() {
            self.autre = adresse(&self.autre)?;
            if self.principal.eq_ignore_ascii_case(&self.autre) {
                return Err(invalide());
            }
        }
        self.nom = self.nom.trim().to_owned();
        self.etiquette = self.etiquette.trim().to_owned();
        for (texte, max) in [(&self.nom, 100), (&self.etiquette, 32)] {
            if texte.chars().count() > max || texte.chars().any(char::is_control) {
                return Err(invalide());
            }
        }
        if self.note.len() > 65536 || !portrait(&self.photo) {
            return Err(invalide());
        }
        self.note = assainir_redaction(&self.note);
        Ok(())
    }
}

async fn fiche(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Query(q): Query<Recherche>,
) -> Result<Json<Value>, ApiError> {
    let cible = adresse(&q.adresse)?;
    sqlite(db, move |db| {
        let mut reader = db.reader()?;
        let tx = reader.transaction()?;
        Ok(Json(stockage::lire(&tx, compte.account_id, &cible)?))
    })
    .await
}

async fn enregistrer(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Json(mut cmd): Json<Edition>,
) -> Result<Json<Value>, ApiError> {
    cmd.adresse = adresse(&cmd.adresse)?;
    cmd.profil.verifier()?;
    sqlite(db, move |db| {
        stockage::sauver(&mut *db.writer()?, compte.account_id, cmd)
    })
    .await?
    .map(Json)
    .ok_or_else(conflit)
}

async fn trier(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Json(mut cmd): Json<Livraison>,
) -> Result<Json<Value>, ApiError> {
    cmd.adresse = adresse(&cmd.adresse)?;
    sqlite(db, move |db| {
        stockage::trier(&mut *db.writer()?, compte.account_id, cmd)
    })
    .await?
    .map(Json)
    .ok_or_else(conflit)
}
