//! Recherche plein texte dans le périmètre affiché : une vue, un dossier du compte ou
//! les lettres retenues par le tri. Les résultats se regroupent par fil, du plus récent
//! au plus ancien, avec la lettre précise trouvée.
mod stockage;
#[cfg(test)]
mod tests;

use std::sync::Arc;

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
};

/// Taille de page servie quand la requête ne précise pas `taille`.
const TAILLE: usize = 30;
const TAILLES: std::ops::RangeInclusive<usize> = 1..=100;
/// Longueur d’une recherche, en caractères.
const LONGUEUR_MAX: usize = 256;
const VUES: [&str; 7] = [
    "reception",
    "flux",
    "justificatifs",
    "favoris",
    "repondre_plus_tard",
    "de_cote",
    "tri",
];

pub(crate) fn router() -> Router<Arc<Database>> {
    Router::new().route("/v1/search", get(chercher))
}

#[derive(Deserialize)]
struct Parametres {
    requete: String,
    perimetre: String,
    /// `1` ajoute les lettres des expéditeurs en attente ou refusés.
    #[serde(default)]
    inclure_tri: u8,
    taille: Option<usize>,
    curseur: Option<String>,
}

/// Dernier fil d’une page : la suivante commence juste après lui.
#[derive(Serialize, Deserialize)]
struct Curseur {
    compte: i64,
    perimetre: String,
    requete: String,
    tri: bool,
    date: i64,
    fil: String,
}

/// Périmètre sous sa clé de liste (`reception`, `dossier/12`, `tri`…).
struct Perimetre {
    cle: String,
    dossier: Option<i64>,
}

impl Perimetre {
    fn lire(valeur: &str) -> Option<Self> {
        match valeur.strip_prefix("dossier/") {
            Some(id) => {
                let dossier = id.parse().ok()?;
                Some(Self {
                    cle: format!("dossier/{dossier}"),
                    dossier: Some(dossier),
                })
            }
            None => VUES.contains(&valeur).then(|| Self {
                cle: valeur.to_owned(),
                dossier: None,
            }),
        }
    }
}

/// Recherche validée : son expression FTS5 ne vise que le segment du compte.
struct Demande {
    compte: i64,
    requete: String,
    expression: String,
    perimetre: Perimetre,
    tri: bool,
    taille: usize,
    apres: Option<(i64, String)>,
}

impl Demande {
    fn lire(compte: i64, parametres: Parametres) -> Option<Self> {
        let requete = parametres.requete.trim().to_owned();
        if requete.chars().count() > LONGUEUR_MAX {
            return None;
        }
        let expression = expression(compte, &requete)?;
        let perimetre = Perimetre::lire(&parametres.perimetre)?;
        let taille = parametres.taille.unwrap_or(TAILLE);
        let mut demande = Self {
            compte,
            requete,
            expression,
            perimetre,
            tri: parametres.inclure_tri == 1,
            taille,
            apres: None,
        };
        if let Some(valeur) = parametres.curseur {
            demande.apres = Some(demande.position(&valeur)?);
        }
        TAILLES.contains(&taille).then_some(demande)
    }

    /// Fil après lequel reprend la page, si le curseur vient de cette même recherche.
    fn position(&self, valeur: &str) -> Option<(i64, String)> {
        let curseur: Curseur = serde_json::from_slice(&hex::decode(valeur).ok()?).ok()?;
        let meme = (&curseur.perimetre, &curseur.requete, curseur.tri)
            == (&self.perimetre.cle, &self.requete, self.tri);
        (meme && curseur.compte == self.compte).then_some((curseur.date, curseur.fil))
    }

    /// Curseur de la page qui suit ce fil.
    fn curseur(&self, date: i64, fil: &str) -> String {
        let curseur = Curseur {
            compte: self.compte,
            perimetre: self.perimetre.cle.clone(),
            requete: self.requete.clone(),
            tri: self.tri,
            date,
            fil: fil.to_owned(),
        };
        hex::encode(serde_json::to_vec(&curseur).expect("curseur de champs JSON scalaires"))
    }
}

/// Expression FTS5 d’une saisie. Chaque mot, entre guillemets, trouve les mots qui
/// commencent ainsi dans l’objet, l’expéditeur, les destinataires ou le texte. Un mot
/// dont la dernière partie n’a qu’un caractère se cherche entier.
fn expression(compte: i64, saisie: &str) -> Option<String> {
    let termes = saisie
        .split_whitespace()
        .filter_map(|mot| {
            let fin = mot
                .split(|c: char| !c.is_alphanumeric())
                .rfind(|p| !p.is_empty())?;
            let echappe = mot.replace('"', "\"\"");
            Some(if fin.chars().nth(1).is_some() {
                format!("\"{echappe}\"*")
            } else {
                format!("\"{echappe}\"")
            })
        })
        .collect::<Vec<_>>();
    (!termes.is_empty()).then(|| {
        format!(
            "account:\"{compte}\" AND {{subject sender recipients body}}:({})",
            termes.join(" ")
        )
    })
}

async fn chercher(
    account: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    parametres: Result<Query<Parametres>, QueryRejection>,
) -> Result<Json<stockage::Recherche>, ApiError> {
    let invalide = || {
        api_error(
            StatusCode::BAD_REQUEST,
            "recherche_invalide",
            "Recherche, périmètre, taille ou curseur invalide.",
        )
    };
    let Query(parametres) = parametres.map_err(|_| invalide())?;
    let demande = Demande::lire(account.account_id, parametres).ok_or_else(invalide)?;
    tokio::task::spawn_blocking(move || -> Result<_, crate::Error> {
        let mut lecteur = db.reader()?;
        let version = crate::lecture::VERSION_DU_RENDU;
        Ok(stockage::chercher(&mut lecteur, &demande, version)?)
    })
    .await
    .map_err(unavailable)?
    .map_err(unavailable)?
    .map(Json)
    .ok_or_else(|| {
        api_error(
            StatusCode::NOT_FOUND,
            "liste_introuvable",
            "Liste de courrier introuvable.",
        )
    })
}
