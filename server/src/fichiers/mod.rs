//! Galerie « Pièces du courrier » : les pièces des lettres lisibles du compte actif,
//! filtrées par famille et par expéditeur, triées par date, nom ou taille, page après
//! page. Les lettres d’un expéditeur en attente ou refusé, les brouillons, la Corbeille
//! et les Indésirables n’y figurent pas.
mod stockage;
#[cfg(test)]
mod tests;

use std::{ops::RangeInclusive, sync::Arc};

use axum::{
    Json, Router,
    extract::{Query, State, rejection::QueryRejection},
    http::StatusCode,
    routing::get,
};
use serde::{Deserialize, Serialize};

use crate::{
    db::Database,
    http::{ApiError, api_error, unavailable},
    session::CompteAuthentifie,
    sync::familles::FAMILLES,
};

/// Pièces servies quand la requête ne précise pas `taille`.
const TAILLE: usize = 30;
const TAILLES: RangeInclusive<usize> = 1..=100;
/// Longueur d’une adresse d’expéditeur, en caractères.
const ADRESSE_MAX: usize = 320;

pub(crate) fn router() -> Router<Arc<Database>> {
    Router::new().route("/v1/files/attachments", get(galerie))
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Tri {
    /// Les plus récentes d’abord.
    #[default]
    Date,
    /// Par nom, de A à Z.
    Nom,
    /// Les plus lourdes d’abord.
    Taille,
}

#[derive(Deserialize)]
struct Parametres {
    #[serde(rename = "type")]
    famille: Option<String>,
    expediteur: Option<String>,
    #[serde(default)]
    tri: Tri,
    taille: Option<usize>,
    curseur: Option<String>,
}

/// Ce qui distingue une galerie d’une autre : un curseur ne sert qu’à la sienne.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Identite {
    famille: Option<String>,
    expediteur: Option<String>,
    tri: Tri,
}

/// Dernière pièce d’une page : la suivante commence juste après elle.
#[derive(Serialize, Deserialize)]
struct Curseur {
    compte: i64,
    galerie: Identite,
    cle: stockage::Cle,
}

impl Identite {
    fn lire_curseur(&self, compte: i64, valeur: &str) -> Option<stockage::Cle> {
        let curseur: Curseur = serde_json::from_slice(&hex::decode(valeur).ok()?).ok()?;
        (curseur.compte == compte && curseur.galerie == *self).then_some(curseur.cle)
    }

    fn curseur(&self, compte: i64, cle: stockage::Cle) -> String {
        let curseur = Curseur {
            compte,
            galerie: self.clone(),
            cle,
        };
        hex::encode(serde_json::to_vec(&curseur).expect("curseur de champs JSON simples"))
    }
}

#[derive(Serialize)]
struct Galerie {
    #[serde(rename = "type")]
    famille: Option<String>,
    expediteur: Option<String>,
    tri: Tri,
    pieces: Vec<stockage::Piece>,
    /// Expéditeurs des pièces de cette famille, pour le filtre.
    expediteurs: Vec<stockage::Expediteur>,
    curseur_suivant: Option<String>,
}

async fn galerie(
    account: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    parametres: Result<Query<Parametres>, QueryRejection>,
) -> Result<Json<Galerie>, ApiError> {
    let invalide = || {
        api_error(
            StatusCode::BAD_REQUEST,
            "galerie_invalide",
            "Filtre, tri, taille ou curseur de galerie invalide.",
        )
    };
    let Query(p) = parametres.map_err(|_| invalide())?;
    let compte = account.account_id;
    let famille = p.famille.filter(|f| !f.is_empty());
    let expediteur = p
        .expediteur
        .map(|e| e.trim().to_lowercase())
        .filter(|e| !e.is_empty());
    let taille = p.taille.unwrap_or(TAILLE);
    if famille.as_deref().is_some_and(|f| !FAMILLES.contains(&f))
        || expediteur
            .as_deref()
            .is_some_and(|e| e.chars().count() > ADRESSE_MAX)
        || !TAILLES.contains(&taille)
    {
        return Err(invalide());
    }
    let galerie = Identite {
        famille,
        expediteur,
        tri: p.tri,
    };
    let apres = match p.curseur.as_deref() {
        Some(valeur) => Some(galerie.lire_curseur(compte, valeur).ok_or_else(invalide)?),
        None => None,
    };
    let demande = galerie.clone();
    let (pieces, expediteurs, suite) =
        tokio::task::spawn_blocking(move || -> Result<_, crate::Error> {
            let db = db.reader()?;
            let (pieces, suite) = stockage::pieces(&db, compte, &demande, apres.as_ref(), taille)?;
            let expediteurs = stockage::expediteurs(&db, compte, demande.famille.as_deref())?;
            Ok((pieces, expediteurs, suite))
        })
        .await
        .map_err(unavailable)?
        .map_err(unavailable)?;
    Ok(Json(Galerie {
        curseur_suivant: suite.map(|cle| galerie.curseur(compte, cle)),
        famille: galerie.famille,
        expediteur: galerie.expediteur,
        tri: galerie.tri,
        pieces,
        expediteurs,
    }))
}
