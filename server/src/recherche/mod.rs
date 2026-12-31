//! Recherche plein texte dans le périmètre choisi : une vue, un dossier avec ou sans ses
//! sous-dossiers, tous les dossiers du compte, ou les lettres retenues par le tri. Les
//! critères avancés (expéditeur, destinataire, objet, texte, nom de pièce, dates, présence
//! d’une pièce) se combinent. Les résultats se regroupent par fil, du plus récent au plus
//! ancien, avec la lettre précise trouvée. Sur demande, la messagerie cherche aussi dans
//! les lettres dont le texte manque encore à l’index.
mod en_ligne;
mod reconstruction;
mod stockage;
pub(crate) use reconstruction::{Avancement, Reconstructions};
#[cfg(test)]
mod tests;

use std::sync::Arc;

use axum::{
    Extension, Json, Router,
    extract::{Query, State, rejection::QueryRejection},
    http::StatusCode,
    routing::get,
};
use serde::{Deserialize, Serialize};

use crate::{
    db::Database,
    http::{ApiError, api_error, unavailable},
    session::CompteAuthentifie,
    sync::Lecteur,
};

/// Taille de page servie quand la requête ne précise pas `taille`.
const TAILLE: usize = 30;
const TAILLES: std::ops::RangeInclusive<usize> = 1..=100;
/// Longueur d’une saisie, en caractères.
const LONGUEUR_MAX: usize = 256;
/// Dates admises, en secondes depuis 1970 : jusqu’à la fin de l’an 9999.
const DATES: std::ops::RangeInclusive<i64> = 0..=253_402_300_799;
const VUES: [&str; 7] = [
    "reception",
    "flux",
    "justificatifs",
    "favoris",
    "repondre_plus_tard",
    "de_cote",
    "tri",
];

pub(crate) fn router(lecteur: Lecteur) -> Router<Arc<Database>> {
    Router::new()
        .route("/v1/search", get(chercher))
        .layer(Extension(lecteur))
}

#[derive(Deserialize)]
pub(crate) struct Parametres {
    #[serde(default)]
    requete: String,
    perimetre: String,
    /// `1` étend un périmètre de dossier à ses sous-dossiers.
    #[serde(default)]
    sous_dossiers: u8,
    /// `1` ajoute les lettres des expéditeurs en attente ou refusés.
    #[serde(default)]
    inclure_tri: u8,
    expediteur: Option<String>,
    destinataire: Option<String>,
    objet: Option<String>,
    texte: Option<String>,
    piece: Option<String>,
    aussi: Option<String>,
    sans: Option<String>,
    expression: Option<String>,
    /// `1` ne garde que les lettres avec une pièce.
    #[serde(default)]
    pieces: u8,
    depuis: Option<i64>,
    avant: Option<i64>,
    /// `1` complète l’index par une recherche sur la messagerie.
    #[serde(default)]
    en_ligne: u8,
    /// Demande uniquement les identifiants trouvés, toutes pages confondues.
    #[serde(default)]
    selection: u8,
    taille: Option<usize>,
    curseur: Option<String>,
}

/// Critères du panneau avancé, rappelés par la réponse. Les dates bornent la réception :
/// `depuis` incluse, `avant` exclue.
#[derive(Serialize, Deserialize, Clone, Default, PartialEq, Debug)]
struct Filtres {
    expediteur: Option<String>,
    destinataire: Option<String>,
    objet: Option<String>,
    texte: Option<String>,
    piece: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    aussi: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sans: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    expression: Option<String>,
    pieces: bool,
    depuis: Option<i64>,
    avant: Option<i64>,
}

impl Filtres {
    /// Champs saisis avec les colonnes de l’index qu’ils interrogent.
    fn saisies(&self) -> [(&'static str, Option<&str>); 6] {
        [
            (LIBRE, self.aussi.as_deref()),
            ("sender", self.expediteur.as_deref()),
            ("recipients", self.destinataire.as_deref()),
            ("subject", self.objet.as_deref()),
            ("body", self.texte.as_deref()),
            ("attachments", self.piece.as_deref()),
        ]
    }
}

/// Ce qui distingue une recherche d’une autre : un curseur ne sert qu’à la sienne.
#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
struct Identite {
    requete: String,
    perimetre: String,
    sous_dossiers: bool,
    tri: bool,
    filtres: Filtres,
    en_ligne: bool,
}

/// Dernier fil d’une page : la suivante commence juste après lui.
#[derive(Serialize, Deserialize)]
struct Curseur {
    compte: i64,
    recherche: Identite,
    date: i64,
    fil: String,
}

/// Périmètre sous sa clé de liste (`reception`, `dossier/12`, `tout`…). `mode` désigne
/// l’ensemble de dossiers d’un périmètre de dossiers : le dossier seul, son arbre ou tous.
struct Perimetre {
    cle: String,
    dossier: Option<i64>,
    mode: Option<&'static str>,
}

impl Perimetre {
    fn lire(valeur: &str, sous_dossiers: bool) -> Option<Self> {
        if let Some(id) = valeur.strip_prefix("dossier/") {
            let dossier = id.parse().ok()?;
            return Some(Self {
                cle: format!("dossier/{dossier}"),
                dossier: Some(dossier),
                mode: Some(if sous_dossiers { "arbre" } else { "dossier" }),
            });
        }
        let mode = (valeur == "tout").then_some("tout");
        (!sous_dossiers && (mode.is_some() || VUES.contains(&valeur))).then(|| Self {
            cle: valeur.to_owned(),
            dossier: None,
            mode,
        })
    }
}

/// Recherche validée : son expression FTS5 ne vise que le segment du compte.
pub(crate) struct Demande {
    compte: i64,
    identite: Identite,
    expression: String,
    perimetre: Perimetre,
    taille: usize,
    apres: Option<(i64, String)>,
}

/// Saisie d’un champ : vide, elle est absente ; sinon elle doit contenir un mot cherchable.
fn saisie(valeur: Option<String>) -> Result<Option<String>, ()> {
    let valeur = valeur.unwrap_or_default();
    let valeur = valeur.trim();
    if valeur.is_empty() {
        return Ok(None);
    }
    if valeur.chars().count() > LONGUEUR_MAX || termes(valeur).is_empty() {
        return Err(());
    }
    Ok(Some(valeur.to_owned()))
}

/// Date d’une borne, dans la plage admise.
fn date(valeur: Option<i64>) -> Result<Option<i64>, ()> {
    match valeur {
        Some(secondes) if !DATES.contains(&secondes) => Err(()),
        autre => Ok(autre),
    }
}

fn filtres(parametres: &mut Parametres) -> Result<Filtres, ()> {
    let filtres = Filtres {
        expediteur: saisie(parametres.expediteur.take())?,
        destinataire: saisie(parametres.destinataire.take())?,
        objet: saisie(parametres.objet.take())?,
        texte: saisie(parametres.texte.take())?,
        piece: saisie(parametres.piece.take())?,
        aussi: saisie(parametres.aussi.take())?,
        sans: saisie(parametres.sans.take())?,
        expression: saisie(parametres.expression.take())?,
        pieces: parametres.pieces == 1,
        depuis: date(parametres.depuis)?,
        avant: date(parametres.avant)?,
    };
    match (filtres.depuis, filtres.avant) {
        (Some(depuis), Some(avant)) if depuis >= avant => Err(()),
        _ => Ok(filtres),
    }
}

impl Demande {
    fn lire(compte: i64, mut parametres: Parametres) -> Option<Self> {
        let requete = saisie(Some(std::mem::take(&mut parametres.requete)))
            .ok()?
            .unwrap_or_default();
        let filtres = filtres(&mut parametres).ok()?;
        let expression = expression(compte, &requete, &filtres)?;
        let sous_dossiers = parametres.sous_dossiers == 1;
        let perimetre = Perimetre::lire(&parametres.perimetre, sous_dossiers)?;
        let taille = parametres.taille.unwrap_or(TAILLE);
        let mut demande = Self {
            compte,
            identite: Identite {
                requete,
                perimetre: perimetre.cle.clone(),
                sous_dossiers,
                tri: parametres.inclure_tri == 1,
                filtres,
                en_ligne: parametres.en_ligne == 1,
            },
            expression,
            perimetre,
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
        (curseur.recherche == self.identite && curseur.compte == self.compte)
            .then_some((curseur.date, curseur.fil))
    }

    /// Curseur de la page qui suit ce fil.
    fn curseur(&self, date: i64, fil: &str) -> String {
        let curseur = Curseur {
            compte: self.compte,
            recherche: self.identite.clone(),
            date,
            fil: fil.to_owned(),
        };
        hex::encode(serde_json::to_vec(&curseur).expect("curseur de champs JSON simples"))
    }
}

/// Mots d’une saisie pour FTS5. Chaque mot, entre guillemets, trouve les mots qui
/// commencent ainsi ; un mot dont la dernière partie n’a qu’un caractère se cherche entier.
fn termes(saisie: &str) -> Vec<String> {
    saisie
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
        .collect()
}

const LIBRE: &str = "{subject sender recipients body attachments}";

/// Expression FTS5 d’une recherche : la saisie libre interroge l’objet, les adresses, le
/// texte et les noms de pièces ; chaque champ du panneau avancé, sa propre colonne. Tous
/// les critères doivent être remplis. Sans aucun mot, rien ne se cherche.
fn expression(compte: i64, requete: &str, filtres: &Filtres) -> Option<String> {
    let mut parties = std::iter::once((LIBRE, Some(requete)))
        .chain(filtres.saisies())
        .filter_map(|(colonnes, saisie)| {
            let termes = termes(saisie?);
            (!termes.is_empty()).then(|| format!("{colonnes}:({})", termes.join(" ")))
        })
        .collect::<Vec<_>>();
    if let Some(phrase) = &filtres.expression {
        let echappee = phrase.replace('"', "\"\"");
        parties.push(format!("{LIBRE}:\"{echappee}\""));
    }
    if parties.is_empty() {
        return None;
    }
    // Limiter aussi les exclusions aux champs de courrier. Un nombre peut être l’id du compte.
    let mut resultat = format!("account:\"{compte}\" AND {}", parties.join(" AND "));
    if let Some(sans) = &filtres.sans {
        resultat.push_str(&format!(" NOT {LIBRE}:({})", termes(sans).join(" OR ")));
    }
    Some(resultat)
}

/// Même validation pour la liste et pour le passage d’une lettre trouvée en ligne.
pub(crate) fn valider(
    compte: i64,
    parametres: Result<Query<Parametres>, QueryRejection>,
) -> Result<(Demande, bool), ApiError> {
    let invalide = || {
        api_error(
            StatusCode::BAD_REQUEST,
            "recherche_invalide",
            "Recherche, périmètre, critère, taille ou curseur invalide.",
        )
    };
    let Query(parametres) = parametres.map_err(|_| invalide())?;
    let selection = parametres.selection == 1;
    let demande = Demande::lire(compte, parametres).ok_or_else(invalide)?;
    Ok((demande, selection))
}

async fn chercher(
    account: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Extension(lecteur): Extension<Lecteur>,
    parametres: Result<Query<Parametres>, QueryRejection>,
) -> Result<Json<stockage::Recherche>, ApiError> {
    let (demande, selection) = valider(account.account_id, parametres)?;
    let demande = Arc::new(demande);
    let version = crate::lecture::VERSION_DU_RENDU;
    let en_ligne = if demande.identite.en_ligne {
        Some(en_ligne::chercher(&db, &lecteur, &demande, version).await)
    } else {
        None
    };
    tokio::task::spawn_blocking(move || -> Result<_, crate::Error> {
        let mut lecteur = db.reader()?;
        Ok(stockage::chercher(
            &mut lecteur,
            &demande,
            version,
            en_ligne.as_ref(),
            selection,
        )?)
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
