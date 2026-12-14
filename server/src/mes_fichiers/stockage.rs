//! Entrées de « Mes fichiers » : les dossiers et les fichiers d’un compte. Les octets d’un
//! fichier vivent dans le dossier des fichiers du compte, sous son emplacement.

use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::Serialize;

use crate::{Error, horloge::maintenant};

/// Une entrée d’un dossier, telle que le navigateur la montre.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Entree {
    pub id: String,
    /// `dossier` ou `fichier`.
    pub genre: String,
    pub nom: String,
    pub version: i64,
    #[serde(rename = "type", skip_serializing_if = "Option::is_none")]
    pub media: Option<String>,
    pub taille: i64,
    pub modifie: i64,
}

/// Un dossier du chemin qui mène au dossier ouvert.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Repere {
    pub id: String,
    pub nom: String,
}

const COLONNES: &str = "id, kind, name, version, media_type, size, updated_at";

fn entree(ligne: &Row) -> rusqlite::Result<Entree> {
    Ok(Entree {
        id: ligne.get(0)?,
        genre: ligne.get(1)?,
        nom: ligne.get(2)?,
        version: ligne.get(3)?,
        media: ligne.get(4)?,
        taille: ligne.get(5)?,
        modifie: ligne.get(6)?,
    })
}

/// Vrai quand le dossier existe pour ce compte. La racine existe toujours.
pub(crate) fn dossier_connu(
    db: &Connection,
    compte: i64,
    dossier: Option<&str>,
) -> rusqlite::Result<bool> {
    let Some(dossier) = dossier else {
        return Ok(true);
    };
    db.query_row(
        "SELECT 1 FROM files WHERE account_id=?1 AND id=?2 AND kind='dossier'",
        params![compte, dossier],
        |_| Ok(()),
    )
    .optional()
    .map(|trouve| trouve.is_some())
}

/// Entrées d’un dossier : les dossiers d’abord, puis les fichiers, chacun par nom.
pub(crate) fn lister(
    db: &Connection,
    compte: i64,
    dossier: Option<&str>,
) -> rusqlite::Result<Vec<Entree>> {
    db.prepare_cached(&format!(
        "SELECT {COLONNES} FROM files WHERE account_id=?1 AND parent IS ?2
         ORDER BY kind='fichier', name COLLATE NOCASE, name"
    ))?
    .query_map(params![compte, dossier], entree)?
    .collect()
}

/// Dossiers de la racine jusqu’à celui-ci compris.
pub(crate) fn chemin(
    db: &Connection,
    compte: i64,
    dossier: Option<&str>,
) -> rusqlite::Result<Vec<Repere>> {
    db.prepare_cached(
        "WITH RECURSIVE ancetres(id, parent, name, rang) AS (
             SELECT id, parent, name, 0 FROM files WHERE account_id=?1 AND id=?2
             UNION ALL
             SELECT f.id, f.parent, f.name, a.rang + 1
             FROM files f JOIN ancetres a ON f.account_id=?1 AND f.id=a.parent
         )
         SELECT id, name FROM ancetres ORDER BY rang DESC",
    )?
    .query_map(params![compte, dossier], |ligne| {
        Ok(Repere {
            id: ligne.get(0)?,
            nom: ligne.get(1)?,
        })
    })?
    .collect()
}

fn pris(db: &Connection, compte: i64, parent: Option<&str>, nom: &str) -> rusqlite::Result<bool> {
    db.query_row(
        "SELECT 1 FROM files
         WHERE account_id=?1 AND coalesce(parent, '')=coalesce(?2, '') AND name=?3",
        params![compte, parent, nom],
        |_| Ok(()),
    )
    .optional()
    .map(|trouve| trouve.is_some())
}

/// « Relevé (2).pdf » pour « Relevé.pdf » : le rang avant l’extension, s’il y en a une.
pub(crate) fn variante(nom: &str, rang: u32) -> String {
    let (base, extension) = match nom.rfind('.') {
        Some(point) if point > 0 => nom.split_at(point),
        _ => (nom, ""),
    };
    let suffixe = format!(" ({rang}){extension}");
    let place = 255usize.saturating_sub(suffixe.chars().count());
    let base: String = base.chars().take(place).collect();
    format!("{base}{suffixe}")
}

/// Le nom proposé, ou sa première variante libre dans ce dossier.
fn nom_libre(
    db: &Connection,
    compte: i64,
    parent: Option<&str>,
    nom: &str,
) -> Result<String, Error> {
    if !pris(db, compte, parent, nom)? {
        return Ok(nom.to_string());
    }
    for rang in 2..=1000 {
        let candidat = variante(nom, rang);
        if !pris(db, compte, parent, &candidat)? {
            return Ok(candidat);
        }
    }
    Err("Aucun nom libre pour ce fichier.".into())
}

/// Un fichier dont les octets sont déjà écrits à son emplacement.
pub(crate) struct Nouveau<'a> {
    pub id: &'a str,
    pub parent: Option<&'a str>,
    pub nom: &'a str,
    pub media: &'a str,
    pub taille: u64,
    pub emplacement: &'a str,
}

/// Enregistre le fichier sous le nom proposé, ou sa première variante libre.
pub(crate) fn ajouter_fichier(
    db: &Connection,
    compte: i64,
    nouveau: &Nouveau,
) -> Result<Entree, Error> {
    let nom = nom_libre(db, compte, nouveau.parent, nouveau.nom)?;
    Ok(db.query_row(
        &format!(
            "INSERT INTO files(account_id, id, kind, parent, name, media_type, size, location,
                               created_at, updated_at)
             VALUES(?1, ?2, 'fichier', ?3, ?4, ?5, ?6, ?7, ?8, ?8) RETURNING {COLONNES}"
        ),
        params![
            compte,
            nouveau.id,
            nouveau.parent,
            nom,
            nouveau.media,
            i64::try_from(nouveau.taille)?,
            nouveau.emplacement,
            maintenant()
        ],
        entree,
    )?)
}

/// Crée un dossier, sauf si le dossier parent porte déjà ce nom.
pub(crate) fn ajouter_dossier(
    db: &Connection,
    compte: i64,
    id: &str,
    parent: Option<&str>,
    nom: &str,
) -> rusqlite::Result<Option<Entree>> {
    if pris(db, compte, parent, nom)? {
        return Ok(None);
    }
    db.query_row(
        &format!(
            "INSERT INTO files(account_id, id, kind, parent, name, created_at, updated_at)
             VALUES(?1, ?2, 'dossier', ?3, ?4, ?5, ?5) RETURNING {COLONNES}"
        ),
        params![compte, id, parent, nom, maintenant()],
        entree,
    )
    .map(Some)
}

/// Ce que la demande change : le nom, le dossier parent, ou les deux.
#[derive(Default)]
pub(crate) struct Changement {
    pub nom: Option<String>,
    /// `Some(None)` ramène l’entrée à la racine.
    pub parent: Option<Option<String>>,
    /// Version que le navigateur a lue ; une autre version refuse le changement.
    pub version: Option<i64>,
}

#[derive(Debug, PartialEq)]
pub(crate) enum Modification {
    Faite(Entree),
    Introuvable,
    NomPris,
    VersionPerimee,
    /// Dossier inconnu, ou l’entrée elle-même ou l’un de ses sous-dossiers.
    DestinationInvalide,
}

/// Vrai quand `destination` est `id` ou se trouve sous lui.
fn sous(db: &Connection, compte: i64, id: &str, destination: &str) -> rusqlite::Result<bool> {
    Ok(chemin(db, compte, Some(destination))?
        .iter()
        .any(|repere| repere.id == id))
}

fn destination_valide(
    db: &Connection,
    compte: i64,
    id: &str,
    destination: Option<&str>,
) -> rusqlite::Result<bool> {
    Ok(dossier_connu(db, compte, destination)?
        && match destination {
            Some(dossier) => !sous(db, compte, id, dossier)?,
            None => true,
        })
}

/// Renomme ou déplace l’entrée. Chaque changement fait avancer sa version.
pub(crate) fn modifier(
    db: &Connection,
    compte: i64,
    id: &str,
    changement: Changement,
) -> rusqlite::Result<Modification> {
    let actuelle: Option<(Option<String>, String, i64)> = db
        .query_row(
            "SELECT parent, name, version FROM files WHERE account_id=?1 AND id=?2",
            params![compte, id],
            |ligne| Ok((ligne.get(0)?, ligne.get(1)?, ligne.get(2)?)),
        )
        .optional()?;
    let Some((parent, nom, version)) = actuelle else {
        return Ok(Modification::Introuvable);
    };
    if changement.version.is_some_and(|lue| lue != version) {
        return Ok(Modification::VersionPerimee);
    }
    let vers = changement.parent.unwrap_or_else(|| parent.clone());
    if vers != parent && !destination_valide(db, compte, id, vers.as_deref())? {
        return Ok(Modification::DestinationInvalide);
    }
    let nom_voulu = changement.nom.unwrap_or_else(|| nom.clone());
    if (vers != parent || nom_voulu != nom) && pris(db, compte, vers.as_deref(), &nom_voulu)? {
        return Ok(Modification::NomPris);
    }
    db.query_row(
        &format!(
            "UPDATE files SET parent=?3, name=?4, version=version + 1, updated_at=?5
             WHERE account_id=?1 AND id=?2 RETURNING {COLONNES}"
        ),
        params![compte, id, vers, nom_voulu, maintenant()],
        entree,
    )
    .map(Modification::Faite)
}

/// Supprime l’entrée et, pour un dossier, tout ce qu’il contient. Rend les emplacements des
/// fichiers retirés, à effacer une fois la suppression validée, ou rien pour une entrée
/// inconnue.
pub(crate) fn supprimer(
    db: &Connection,
    compte: i64,
    id: &str,
) -> rusqlite::Result<Option<Vec<String>>> {
    let emplacements = db
        .prepare_cached(
            "WITH RECURSIVE contenu(id) AS (
                 SELECT id FROM files WHERE account_id=?1 AND id=?2
                 UNION ALL
                 SELECT f.id FROM files f JOIN contenu c ON f.account_id=?1 AND f.parent=c.id
             )
             SELECT location FROM files
             WHERE account_id=?1 AND id IN contenu AND location IS NOT NULL",
        )?
        .query_map(params![compte, id], |ligne| ligne.get(0))?
        .collect::<rusqlite::Result<Vec<String>>>()?;
    let retirees = db.execute(
        "DELETE FROM files WHERE account_id=?1 AND id=?2",
        params![compte, id],
    )?;
    Ok((retirees > 0).then_some(emplacements))
}

/// Un fichier à servir ou à copier.
#[derive(Debug, PartialEq)]
pub(crate) struct Fichier {
    pub nom: String,
    pub media: String,
    pub taille: u64,
    pub emplacement: String,
}

pub(crate) fn fichier(db: &Connection, compte: i64, id: &str) -> rusqlite::Result<Option<Fichier>> {
    db.query_row(
        "SELECT name, media_type, size, location FROM files
         WHERE account_id=?1 AND id=?2 AND kind='fichier'",
        params![compte, id],
        |ligne| {
            Ok(Fichier {
                nom: ligne.get(0)?,
                media: ligne.get(1)?,
                taille: u64::try_from(ligne.get::<_, i64>(2)?).unwrap_or(0),
                emplacement: ligne.get(3)?,
            })
        },
    )
    .optional()
}

/// Nom d’entrée accepté : sans espace autour, de 1 à 255 caractères, sans barre oblique ni
/// caractère de contrôle, et ni « . » ni « .. ».
pub(crate) fn nom_valide(nom: &str) -> Option<String> {
    let nom = nom.trim();
    let longueur = nom.chars().count();
    ((1..=255).contains(&longueur)
        && !matches!(nom, "." | "..")
        && !nom.chars().any(|c| c == '/' || c == '\\' || c.is_control()))
    .then(|| nom.to_string())
}
