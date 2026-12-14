//! Liens de partage, rangés par compte et par fichier, et retrouvés par l’empreinte de leur
//! jeton.
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use crate::mes_fichiers::stockage::Fichier;

/// Un lien tel que son créateur le voit : jamais son jeton.
#[derive(Debug, PartialEq, Serialize)]
pub(crate) struct Lien {
    pub id: String,
    /// Création, échéance et révocation, en secondes depuis l’époque Unix.
    pub cree_a: i64,
    pub expire_a: i64,
    pub revoque_a: Option<i64>,
}

/// Le fichier d’un lien et sa version actuelle, si le compte l’a encore.
pub(super) fn version(
    db: &Connection,
    compte: i64,
    fichier: &str,
) -> rusqlite::Result<Option<i64>> {
    db.query_row(
        "SELECT version FROM files WHERE account_id=?1 AND id=?2 AND kind='fichier'",
        params![compte, fichier],
        |ligne| ligne.get(0),
    )
    .optional()
}

/// Un nouveau lien, valable `duree` secondes à partir de maintenant.
pub(super) struct Nouveau<'a> {
    pub id: &'a str,
    pub fichier: &'a str,
    pub version: i64,
    pub empreinte: &'a [u8],
    pub duree: i64,
}

pub(super) fn creer(db: &Connection, compte: i64, lien: &Nouveau<'_>) -> rusqlite::Result<Lien> {
    db.query_row(
        "INSERT INTO share_links(account_id, id, file_id, file_version, token_hash, created_at,
         expires_at) VALUES(?1, ?2, ?3, ?4, ?5, unixepoch(), unixepoch() + ?6)
         RETURNING id, created_at, expires_at, revoked_at",
        params![
            compte,
            lien.id,
            lien.fichier,
            lien.version,
            lien.empreinte,
            lien.duree
        ],
        |ligne| {
            Ok(Lien {
                id: ligne.get(0)?,
                cree_a: ligne.get(1)?,
                expire_a: ligne.get(2)?,
                revoque_a: ligne.get(3)?,
            })
        },
    )
}

/// Les liens encore valables d’un fichier, du plus récent au plus ancien.
pub(super) fn actifs(db: &Connection, compte: i64, fichier: &str) -> rusqlite::Result<Vec<Lien>> {
    let mut requete = db.prepare(
        "SELECT id, created_at, expires_at, revoked_at FROM share_links
         WHERE account_id=?1 AND file_id=?2 AND revoked_at IS NULL AND expires_at > unixepoch()
         ORDER BY created_at DESC, id",
    )?;
    requete
        .query_map(params![compte, fichier], |ligne| {
            Ok(Lien {
                id: ligne.get(0)?,
                cree_a: ligne.get(1)?,
                expire_a: ligne.get(2)?,
                revoque_a: ligne.get(3)?,
            })
        })?
        .collect()
}

/// Révoque le lien ; rend faux s’il n’existe pas ou l’était déjà.
pub(super) fn revoquer(
    db: &Connection,
    compte: i64,
    fichier: &str,
    lien: &str,
) -> rusqlite::Result<bool> {
    let changes = db.execute(
        "UPDATE share_links SET revoked_at=unixepoch()
         WHERE account_id=?1 AND file_id=?2 AND id=?3 AND revoked_at IS NULL",
        params![compte, fichier, lien],
    )?;
    Ok(changes == 1)
}

/// Le fichier qu’ouvre un jeton encore valable, retrouvé par son empreinte.
pub(super) fn ouvert(db: &Connection, empreinte: &[u8]) -> rusqlite::Result<Option<Fichier>> {
    db.query_row(
        "SELECT f.name, f.media_type, f.size, f.location FROM share_links l
         JOIN files f ON f.account_id=l.account_id AND f.id=l.file_id
         WHERE l.token_hash=?1 AND l.revoked_at IS NULL AND l.expires_at > unixepoch()
         AND f.kind='fichier'",
        [empreinte],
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
