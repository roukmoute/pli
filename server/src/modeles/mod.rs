//! Modèles de rédaction du compte actif : un nom, un objet et un corps en texte et en HTML
//! assaini. La rédaction insère un modèle en copiant son contenu dans le brouillon : le
//! brouillon ne garde aucun lien avec lui, et modifier l’un ne change pas l’autre.
pub(crate) mod stockage;
#[cfg(test)]
mod tests;

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{Path, State, rejection::JsonRejection},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{get, put},
};
use serde::{Deserialize, Serialize};

use crate::{
    db::Database,
    http::api_error,
    lecture::{assainir_redaction, sqlite},
    mes_fichiers::nouvel_identifiant,
    session::CompteAuthentifie,
};
use stockage::{Contenu, Modele, Modification};

/// Longueur maximale d’un nom de modèle, en caractères.
const NOM_MAX: usize = 100;
/// Longueur maximale d’un objet, en caractères.
const OBJET_MAX: usize = 255;
/// Longueur maximale du texte d’un modèle, en caractères.
const TEXTE_MAX: usize = 100_000;
/// Taille maximale du HTML d’un modèle avant assainissement, en octets.
const HTML_MAX: usize = 200_000;

pub(crate) fn router() -> Router<Arc<Database>> {
    Router::new()
        .route("/v1/templates", get(lister).post(creer))
        .route("/v1/templates/{id}", put(modifier).delete(supprimer))
}

fn erreur(statut: StatusCode, code: &'static str, message: &'static str) -> Response {
    api_error(statut, code, message).into_response()
}

fn invalide() -> Response {
    erreur(
        StatusCode::UNPROCESSABLE_ENTITY,
        "modele_invalide",
        "Un modèle porte un nom de 1 à 100 caractères, un objet d’une ligne et un corps de taille raisonnable.",
    )
}

fn introuvable() -> Response {
    erreur(
        StatusCode::NOT_FOUND,
        "modele_introuvable",
        "Ce modèle est introuvable.",
    )
}

fn nom_pris() -> Response {
    erreur(
        StatusCode::CONFLICT,
        "nom_pris",
        "Un autre modèle porte déjà ce nom.",
    )
}

/// Ce que le navigateur envoie d’un modèle.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Demande {
    nom: String,
    #[serde(default)]
    objet: String,
    #[serde(default)]
    texte: String,
    #[serde(default)]
    html: String,
}

/// Une ligne sans caractère de contrôle, de `max` caractères au plus.
fn ligne(valeur: &str, max: usize) -> bool {
    valeur.chars().count() <= max && !valeur.chars().any(char::is_control)
}

/// Vérifie la demande et assainit son HTML.
fn contenu(demande: Demande) -> Option<Contenu> {
    let nom = demande.nom.trim().to_string();
    let valide = !nom.is_empty()
        && ligne(&nom, NOM_MAX)
        && ligne(&demande.objet, OBJET_MAX)
        && demande.texte.chars().count() <= TEXTE_MAX
        && demande.html.len() <= HTML_MAX;
    valide.then(|| Contenu {
        nom,
        objet: demande.objet,
        texte: demande.texte,
        html: assainir_redaction(&demande.html),
    })
}

#[derive(Serialize)]
struct Liste {
    modeles: Vec<Modele>,
}

async fn lister(compte: CompteAuthentifie, State(db): State<Arc<Database>>) -> Response {
    let compte = compte.account_id;
    match sqlite(db, move |db| Ok(stockage::lister(&*db.reader()?, compte)?)).await {
        Ok(modeles) => Json(Liste { modeles }).into_response(),
        Err(panne) => panne.into_response(),
    }
}

async fn creer(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    demande: Result<Json<Demande>, JsonRejection>,
) -> Response {
    let Some(contenu) = demande.ok().and_then(|Json(d)| contenu(d)) else {
        return invalide();
    };
    let compte = compte.account_id;
    let issue = sqlite(db, move |db| {
        let id = nouvel_identifiant()?;
        Ok(stockage::creer(&*db.writer()?, compte, &id, &contenu)?)
    })
    .await;
    match issue {
        Ok(Some(modele)) => (StatusCode::CREATED, Json(modele)).into_response(),
        Ok(None) => nom_pris(),
        Err(panne) => panne.into_response(),
    }
}

async fn modifier(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Path(id): Path<String>,
    demande: Result<Json<Demande>, JsonRejection>,
) -> Response {
    let Some(contenu) = demande.ok().and_then(|Json(d)| contenu(d)) else {
        return invalide();
    };
    let compte = compte.account_id;
    let issue = sqlite(db, move |db| {
        Ok(stockage::modifier(&*db.writer()?, compte, &id, &contenu)?)
    })
    .await;
    match issue {
        Ok(Modification::Faite(modele)) => Json(modele).into_response(),
        Ok(Modification::Introuvable) => introuvable(),
        Ok(Modification::NomPris) => nom_pris(),
        Err(panne) => panne.into_response(),
    }
}

async fn supprimer(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Path(id): Path<String>,
) -> Response {
    let compte = compte.account_id;
    match sqlite(db, move |db| {
        Ok(stockage::supprimer(&*db.writer()?, compte, &id)?)
    })
    .await
    {
        Ok(true) => StatusCode::NO_CONTENT.into_response(),
        Ok(false) => introuvable(),
        Err(panne) => panne.into_response(),
    }
}
