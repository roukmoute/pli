//! Arborescence des dossiers : création, renommage, déplacement et masquage.

use std::sync::Arc;

use axum::{
    Extension, Json, Router,
    extract::{Path, State, rejection::JsonRejection},
    http::StatusCode,
    routing::{get, patch, put},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;

use super::{Folders, Lecteur, imap::Refus, lecture::Amenagement, store};
use crate::{
    db::Database,
    http::{ApiError, api_error},
    lecture::sqlite,
    session::CompteAuthentifie,
};

const LONGUEUR: usize = 100;

pub(crate) fn router(lecteur: Lecteur) -> Router<Arc<Database>> {
    Router::new()
        .route("/v1/folders", get(super::folders).post(creer))
        .route("/v1/folders/archive", put(super::choisir_archives))
        .route("/v1/folders/{id}", patch(modifier))
        .layer(Extension(lecteur))
}

#[derive(Deserialize)]
struct Creation {
    nom: String,
    /// Sans parent, le dossier est créé à la racine de la boîte.
    parent: Option<i64>,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
enum Modification {
    Renommer {
        nom: String,
    },
    /// Sans parent, le dossier rejoint la racine de la boîte.
    Deplacer {
        parent: Option<i64>,
    },
    Masquer,
    Afficher,
}

/// Ce qui empêche de modifier l’arborescence.
#[derive(Debug, PartialEq)]
enum Obstacle {
    Introuvable,
    Reserve,
    Nom,
    Parent,
    Existant,
}

/// Emplacement dans l’arborescence : un dossier ou, quand le chemin est vide,
/// la racine de la boîte.
struct Lieu {
    chemin: String,
    delimiteur: Option<String>,
}

impl Lieu {
    // Chemin du sous-dossier qui porte ce nom déjà encodé.
    fn enfant(&self, segment: &str) -> Option<String> {
        if self.chemin.is_empty() {
            return Some(segment.to_owned());
        }
        let delimiteur = self.delimiteur.as_deref()?;
        Some(format!("{}{delimiteur}{segment}", self.chemin))
    }

    // Chemin du parent, délimiteur compris, puis nom du dossier.
    fn couper(&self) -> (&str, &str) {
        let coupe = self
            .delimiteur
            .as_deref()
            .and_then(|delimiteur| self.chemin.rfind(delimiteur).map(|i| i + delimiteur.len()))
            .unwrap_or(0);
        self.chemin.split_at(coupe)
    }

    // Vrai pour ce dossier et pour chacun de ses sous-dossiers.
    fn contient(&self, chemin: &str) -> bool {
        match (chemin.strip_prefix(&self.chemin), &self.delimiteur) {
            (Some(""), _) => true,
            (Some(suite), Some(delimiteur)) => suite.starts_with(delimiteur.as_str()),
            _ => false,
        }
    }
}

// Nom tel que la messagerie l’enregistre : en UTF-7 modifié (RFC 3501).
// Le délimiteur ou un joker de LIST désigneraient un autre chemin.
fn segment(nom: &str, delimiteur: Option<&str>) -> Option<String> {
    let nom = nom.trim();
    let utilisable = !nom.is_empty()
        && nom.chars().count() <= LONGUEUR
        && !nom
            .chars()
            .any(|c| c.is_control() || matches!(c, '%' | '*'))
        && !delimiteur.is_some_and(|delimiteur| nom.contains(delimiteur))
        && !nom.eq_ignore_ascii_case("INBOX");
    utilisable.then(|| encodify::utf7::IMAP.encode(nom))
}

// Parent demandé : un dossier du compte ou, sans identifiant, la racine de sa boîte,
// dont le délimiteur est celui de la boîte de réception.
fn parent(db: &Connection, compte: i64, id: Option<i64>) -> rusqlite::Result<Option<Lieu>> {
    db.query_row(
        "SELECT CASE WHEN ?2 IS NULL THEN '' ELSE remote_path END, delimiter FROM folders
         WHERE account_id=?1 AND CASE WHEN ?2 IS NULL THEN role IS 'inbox' ELSE id=?2 END
         LIMIT 1",
        params![compte, id],
        |r| {
            Ok(Lieu {
                chemin: r.get(0)?,
                delimiteur: r.get(1)?,
            })
        },
    )
    .optional()
}

// Dossier personnel à modifier. Un dossier à rôle garde son nom, sa place et son affichage.
fn personnel(db: &Connection, compte: i64, id: i64) -> rusqlite::Result<Result<Lieu, Obstacle>> {
    let trouve = db
        .query_row(
            "SELECT f.remote_path, f.delimiter, r.role IS NULL
             FROM folders f JOIN folder_roles r ON r.folder_id=f.id
             WHERE (f.account_id,f.id)=(?1,?2)",
            [compte, id],
            |r| {
                let lieu = Lieu {
                    chemin: r.get(0)?,
                    delimiteur: r.get(1)?,
                };
                Ok((lieu, r.get::<_, bool>(2)?))
            },
        )
        .optional()?;
    Ok(match trouve {
        Some((lieu, true)) => Ok(lieu),
        Some(_) => Err(Obstacle::Reserve),
        None => Err(Obstacle::Introuvable),
    })
}

fn connu(db: &Connection, compte: i64, chemin: &str) -> rusqlite::Result<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM folders WHERE (account_id,remote_path)=(?1,?2))",
        params![compte, chemin],
        |r| r.get(0),
    )
}

type Plan = rusqlite::Result<Result<Option<Amenagement>, Obstacle>>;

fn creation(db: &Connection, compte: i64, demande: &Creation) -> Plan {
    let Some(parent) = parent(db, compte, demande.parent)? else {
        return Ok(Err(Obstacle::Parent));
    };
    let Some(segment) = segment(&demande.nom, parent.delimiteur.as_deref()) else {
        return Ok(Err(Obstacle::Nom));
    };
    // Sans délimiteur, la messagerie ne range aucun dossier sous un autre.
    let Some(chemin) = parent.enfant(&segment) else {
        return Ok(Err(Obstacle::Parent));
    };
    if connu(db, compte, &chemin)? {
        return Ok(Err(Obstacle::Existant));
    }
    Ok(Ok(Some(Amenagement::Creation(chemin))))
}

// Le masquage se règle ici. Un renommage ou un déplacement attend la messagerie.
fn modification(db: &Connection, compte: i64, id: i64, demande: &Modification) -> Plan {
    let lieu = match personnel(db, compte, id)? {
        Ok(lieu) => lieu,
        Err(obstacle) => return Ok(Err(obstacle)),
    };
    let nouveau = match demande {
        Modification::Masquer | Modification::Afficher => {
            store::hide(db, compte, id, matches!(demande, Modification::Masquer))?;
            return Ok(Ok(None));
        }
        Modification::Renommer { nom } => {
            let Some(segment) = segment(nom, lieu.delimiteur.as_deref()) else {
                return Ok(Err(Obstacle::Nom));
            };
            format!("{}{segment}", lieu.couper().0)
        }
        Modification::Deplacer { parent: choisi } => {
            // Un dossier ne se range ni sous lui-même ni sous l’un de ses sous-dossiers.
            let arrivee = parent(db, compte, *choisi)?
                .filter(|parent| !lieu.contient(&parent.chemin))
                .and_then(|parent| parent.enfant(lieu.couper().1));
            let Some(arrivee) = arrivee else {
                return Ok(Err(Obstacle::Parent));
            };
            arrivee
        }
    };
    if nouveau == lieu.chemin {
        return Ok(Ok(None));
    }
    if connu(db, compte, &nouveau)? {
        return Ok(Err(Obstacle::Existant));
    }
    Ok(Ok(Some(Amenagement::Renommage {
        ancien: lieu.chemin,
        nouveau,
        delimiteur: lieu.delimiteur,
    })))
}

fn refus(obstacle: Obstacle) -> ApiError {
    let (statut, code, message) = match obstacle {
        Obstacle::Introuvable => (
            StatusCode::NOT_FOUND,
            "dossier_introuvable",
            "Ce dossier est introuvable.",
        ),
        Obstacle::Reserve => (
            StatusCode::CONFLICT,
            "dossier_reserve",
            "Ce dossier garde son nom, sa place et son affichage.",
        ),
        Obstacle::Nom => (
            StatusCode::UNPROCESSABLE_ENTITY,
            "nom_invalide",
            "Ce nom de dossier n’est pas utilisable.",
        ),
        Obstacle::Parent => (
            StatusCode::UNPROCESSABLE_ENTITY,
            "parent_invalide",
            "Ce dossier ne peut pas être rangé à cet endroit.",
        ),
        Obstacle::Existant => (
            StatusCode::CONFLICT,
            "dossier_existant",
            "Un dossier porte déjà ce nom à cet endroit.",
        ),
    };
    api_error(statut, code, message)
}

fn invalide(rejet: JsonRejection) -> ApiError {
    api_error(
        rejet.status(),
        "dossier_invalide",
        "Demande de dossier invalide.",
    )
}

// Applique le plan sous l’écriture du compte, puis rend la liste des dossiers à jour.
async fn amenager(
    db: Arc<Database>,
    lecteur: Lecteur,
    compte: i64,
    planifier: impl FnOnce(&Connection) -> Plan + Send + 'static,
) -> Result<Json<Folders>, ApiError> {
    let _ecriture = lecteur.ecriture(compte).await;
    let plan = sqlite(db.clone(), move |db| Ok(planifier(&*db.writer()?)?)).await?;
    if let Some(amenagement) = plan.map_err(refus)? {
        lecteur
            .amenager(compte, amenagement)
            .await
            .map_err(|erreur| {
                if erreur.is::<Refus>() {
                    api_error(
                        StatusCode::CONFLICT,
                        "dossier_refuse",
                        "La messagerie a refusé ce changement.",
                    )
                } else {
                    api_error(
                        StatusCode::SERVICE_UNAVAILABLE,
                        "messagerie_indisponible",
                        "La messagerie n’a pas confirmé ce changement.",
                    )
                }
            })?;
    }
    let folders = sqlite(db, move |db| Ok(store::folders(&*db.reader()?, compte)?)).await?;
    Ok(Json(Folders { folders }))
}

async fn creer(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Extension(lecteur): Extension<Lecteur>,
    demande: Result<Json<Creation>, JsonRejection>,
) -> Result<Json<Folders>, ApiError> {
    let Json(demande) = demande.map_err(invalide)?;
    let compte = compte.account_id;
    amenager(db, lecteur, compte, move |db| {
        creation(db, compte, &demande)
    })
    .await
}

async fn modifier(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Extension(lecteur): Extension<Lecteur>,
    Path(id): Path<i64>,
    demande: Result<Json<Modification>, JsonRejection>,
) -> Result<Json<Folders>, ApiError> {
    let Json(demande) = demande.map_err(invalide)?;
    let compte = compte.account_id;
    amenager(db, lecteur, compte, move |db| {
        modification(db, compte, id, &demande)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lieu(chemin: &str, delimiteur: Option<&str>) -> Lieu {
        Lieu {
            chemin: chemin.into(),
            delimiteur: delimiteur.map(str::to_owned),
        }
    }

    #[test]
    fn encode_un_nom_utilisable_et_refuse_les_autres() {
        assert_eq!(
            segment("  Devis 2026 ", Some(".")).as_deref(),
            Some("Devis 2026")
        );
        assert_eq!(
            segment("Été & co", Some("/")).as_deref(),
            Some("&AMk-t&AOk- &- co")
        );
        assert_eq!(segment("a/b", Some(".")).as_deref(), Some("a/b"));
        assert_eq!(segment("a.b", None).as_deref(), Some("a.b"));
        let long = "x".repeat(LONGUEUR);
        assert_eq!(segment(&long, Some(".")), Some(long.clone()));
        // Cent lettres accentuées restent cent caractères.
        assert!(segment(&"é".repeat(LONGUEUR), Some(".")).is_some());
        for refuse in [
            "",
            "   ",
            "a.b",
            "Jo%ker",
            "Jo*ker",
            "Saut\nde ligne",
            "Tab\tulation",
            "inbox",
            " INBOX ",
            &format!("{long}x"),
        ] {
            assert_eq!(segment(refuse, Some(".")), None, "{refuse:?}");
        }
    }

    #[test]
    fn compose_les_chemins_de_l_arborescence() {
        let racine = lieu("", Some("."));
        assert_eq!(racine.enfant("Devis").as_deref(), Some("Devis"));
        assert_eq!(lieu("", None).enfant("Devis").as_deref(), Some("Devis"));
        let projets = lieu("Projets", Some("."));
        assert_eq!(projets.enfant("Devis").as_deref(), Some("Projets.Devis"));
        assert_eq!(lieu("Projets", None).enfant("Devis"), None);
        assert_eq!(lieu("A", Some("::")).enfant("B").as_deref(), Some("A::B"));

        assert_eq!(
            lieu("Projets.Devis.2026", Some(".")).couper(),
            ("Projets.Devis.", "2026")
        );
        assert_eq!(lieu("A::B", Some("::")).couper(), ("A::", "B"));
        assert_eq!(projets.couper(), ("", "Projets"));
        assert_eq!(lieu("Projets.Devis", None).couper(), ("", "Projets.Devis"));

        for (chemin, attendu) in [
            ("Projets", true),
            ("Projets.Devis", true),
            ("Projets.Devis.2026", true),
            ("Projets2", false),
            ("Projet", false),
            ("Autres.Projets", false),
            ("", false),
        ] {
            assert_eq!(projets.contient(chemin), attendu, "{chemin}");
        }
        // Sans délimiteur, un dossier n’a pas de sous-dossier.
        assert!(lieu("Projets", None).contient("Projets"));
        assert!(!lieu("Projets", None).contient("Projets.Devis"));
    }
}
