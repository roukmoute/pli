//! Recyclage du vieux courrier, comme chez HEY. Une boîte règle le Flux, des adresses ou
//! des domaines sur 30 jours, 90 jours ou 2 ans ; sans règle, rien n’est recyclé. Le
//! service envoie à la Corbeille de la messagerie, pièces comprises, chaque fil dont la
//! lettre la plus récente dépasse sa période, sans navigateur ouvert : la tâche tourne au
//! démarrage, après chaque réglage et à intervalle régulier, et rattrape ainsi un arrêt.
pub(crate) mod stockage;
#[cfg(test)]
mod tests;

use std::{collections::BTreeMap, sync::Arc, time::Duration};

use axum::{
    Extension, Json, Router,
    extract::{
        Path, State,
        rejection::{JsonRejection, PathRejection},
    },
    http::StatusCode,
    routing::{get, post},
};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use tokio::sync::Notify;

use crate::{
    Error,
    db::Database,
    horloge::maintenant,
    http::{ApiError, api_error},
    lecture::sqlite,
    session::CompteAuthentifie,
    sync::Lecteur,
};
use stockage::{Genre, PERIODES};

/// Intervalle entre deux passages du recyclage.
const RYTHME: Duration = Duration::from_secs(15 * 60);
/// Longueur maximale d’une adresse ou d’un domaine réglé.
const CIBLE_MAX: usize = 254;

/// Période après laquelle le Flux d’une boîte neuve se recycle, comme chez HEY.
const FLUX_PAR_DEFAUT: u16 = 90;

/// Donne à une boîte neuve le recyclage de son Flux par défaut.
pub(crate) fn flux_par_defaut(db: &Connection, compte: i64) -> rusqlite::Result<()> {
    stockage::regler(db, compte, Genre::Flux, "", Some(FLUX_PAR_DEFAUT))
}

/// Réveille le recyclage, par exemple après un réglage.
#[derive(Clone)]
struct Reveil(Arc<Notify>);

pub(crate) fn router(db: Arc<Database>, lecteur: Lecteur) -> Router<Arc<Database>> {
    let reveil = Arc::new(Notify::new());
    tokio::spawn(boucle(db, lecteur, reveil.clone()));
    Router::new()
        .route("/v1/recycling", get(etat).put(regler))
        .route(
            "/v1/recycling/presentation",
            post(presentation).put(classer_presentation),
        )
        .route("/v1/threads/{id}/recycling", get(exclusion).put(exclure))
        .layer(Extension(Reveil(reveil)))
}

async fn boucle(db: Arc<Database>, lecteur: Lecteur, reveil: Arc<Notify>) {
    loop {
        // Une messagerie injoignable n’arrête pas la tâche : le passage suivant reprend.
        let _ = recycler(db.clone(), &lecteur).await;
        let _ = tokio::time::timeout(RYTHME, reveil.notified()).await;
    }
}

/// Passage du recyclage : chaque fil dû part à la Corbeille par la file d’opérations.
pub(crate) async fn recycler(db: Arc<Database>, lecteur: &Lecteur) -> Result<(), Error> {
    let reveillees = tokio::task::spawn_blocking(move || passage(&db, maintenant()))
        .await
        .map_err(|_| "Recyclage interrompu.")??;
    for compte in reveillees {
        lecteur.appliquer(compte);
    }
    Ok(())
}

/// Dépose, pour chaque boîte réglée, une opération Corbeille par liste de fils dus. Rend
/// les boîtes dont la file d’opérations doit se réveiller.
fn passage(db: &Database, maintenant: i64) -> Result<Vec<i64>, Error> {
    let mut reveillees = Vec::new();
    // Chaque lecture rend sa connexion avant l’écriture : le passage ne retient pas de
    // lecteur pendant qu’il attend la connexion d’écriture.
    let comptes = stockage::comptes(&*db.reader()?)?;
    for compte in comptes {
        let dus = stockage::a_recycler(&*db.reader()?, compte, maintenant)?;
        let mut par_liste: BTreeMap<String, Vec<String>> = BTreeMap::new();
        for (liste, fil) in dus {
            par_liste.entry(liste).or_default().push(fil);
        }
        for (liste, fils) in &par_liste {
            crate::operations::recycler(db, compte, liste, fils)?;
        }
        if !par_liste.is_empty() {
            reveillees.push(compte);
        }
    }
    Ok(reveillees)
}

fn invalide() -> ApiError {
    api_error(
        StatusCode::UNPROCESSABLE_ENTITY,
        "recyclage_invalide",
        "Réglage de recyclage invalide.",
    )
}

async fn etat(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
) -> Result<Json<stockage::Etat>, ApiError> {
    let compte = compte.account_id;
    sqlite(db, move |db| Ok(stockage::lire(&*db.reader()?, compte)?))
        .await
        .map(Json)
}

#[derive(Deserialize)]
struct Reglage {
    genre: Genre,
    #[serde(default)]
    cible: String,
    jours: Option<u16>,
}

#[derive(Serialize)]
struct Effet {
    /// Fils que le réglage recycle aussitôt : leur lettre la plus récente est déjà ancienne.
    aussitot: usize,
}

/// Une adresse ou un domaine se règle en minuscules ; le Flux n’a pas de cible.
fn cible(genre: Genre, brute: &str) -> Option<String> {
    let cible = brute.trim().trim_start_matches('@').to_lowercase();
    let lisible =
        cible.len() <= CIBLE_MAX && !cible.chars().any(|c| c.is_whitespace() || c.is_control());
    match genre {
        Genre::Flux => Some(String::new()),
        Genre::Adresse if lisible && cible.split_once('@').is_some_and(domaine_valide_de) => {
            Some(cible)
        }
        Genre::Domaine if lisible && domaine_valide(&cible) => Some(cible),
        _ => None,
    }
}

fn domaine_valide_de((local, domaine): (&str, &str)) -> bool {
    !local.is_empty() && domaine_valide(domaine)
}

// Un domaine a au moins deux étiquettes, faites de lettres, de chiffres et de tirets.
fn domaine_valide(domaine: &str) -> bool {
    domaine.contains('.')
        && domaine.split('.').all(|etiquette| {
            !etiquette.is_empty() && etiquette.chars().all(|c| c.is_alphanumeric() || c == '-')
        })
}

async fn regler(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Extension(Reveil(reveil)): Extension<Reveil>,
    entree: Result<Json<Reglage>, JsonRejection>,
) -> Result<Json<Effet>, ApiError> {
    let Json(reglage) = entree.map_err(|_| invalide())?;
    let jours = reglage.jours.filter(|j| PERIODES.contains(j));
    if reglage.jours.is_some() && jours.is_none() {
        return Err(invalide());
    }
    let cible = cible(reglage.genre, &reglage.cible).ok_or_else(invalide)?;
    let compte = compte.account_id;
    let aussitot = sqlite(db, move |db| {
        stockage::regler(&*db.writer()?, compte, reglage.genre, &cible, jours)?;
        Ok(stockage::a_recycler(&*db.reader()?, compte, maintenant())?.len())
    })
    .await?;
    reveil.notify_one();
    Ok(Json(Effet { aussitot }))
}

#[derive(Deserialize, Serialize)]
struct Exclusion {
    exclu: bool,
}

async fn exclusion(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    chemin: Result<Path<String>, PathRejection>,
) -> Result<Json<Exclusion>, ApiError> {
    let Ok(Path(fil)) = chemin else {
        return Err(invalide());
    };
    let compte = compte.account_id;
    sqlite(db, move |db| {
        Ok(stockage::exclu(&*db.reader()?, compte, &fil)?)
    })
    .await
    .map(|exclu| Json(Exclusion { exclu }))
}

async fn exclure(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    chemin: Result<Path<String>, PathRejection>,
    entree: Result<Json<Exclusion>, JsonRejection>,
) -> Result<Json<Exclusion>, ApiError> {
    let (Ok(Path(fil)), Ok(Json(Exclusion { exclu }))) = (chemin, entree) else {
        return Err(invalide());
    };
    let compte = compte.account_id;
    sqlite(db, move |db| {
        Ok(stockage::exclure(&*db.writer()?, compte, &fil, exclu)?)
    })
    .await
    .map(|()| Json(Exclusion { exclu }))
}

async fn presentation(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
) -> Result<StatusCode, ApiError> {
    let compte = compte.account_id;
    sqlite(db, move |db| {
        Ok(stockage::lire_presentation(
            &*db.writer()?,
            compte,
            maintenant(),
        )?)
    })
    .await
    .map(|()| StatusCode::NO_CONTENT)
}

#[derive(Serialize)]
struct ReceptionLettre {
    recu_le: i64,
}

#[derive(Deserialize)]
struct ClassementLettre {
    action: stockage::ActionLettre,
}

async fn classer_presentation(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Json(classement): Json<ClassementLettre>,
) -> Result<Json<ReceptionLettre>, ApiError> {
    sqlite(db, move |db| {
        Ok(stockage::classer_presentation(
            &*db.writer()?,
            compte.account_id,
            classement.action,
        )?)
    })
    .await
    .map(|recu_le| Json(ReceptionLettre { recu_le }))
}
