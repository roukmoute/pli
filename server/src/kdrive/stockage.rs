//! Liaison de chaque boîte à un kDrive, et intégration que l’administration permet ou non.
use rusqlite::{Connection, OptionalExtension, params};

use crate::{Error, db::Database};

/// Le kDrive lié à une boîte, avec son jeton chiffré.
pub(super) struct Liaison {
    pub drive: i64,
    pub nom: String,
    pub jeton: Vec<u8>,
    /// Date de la liaison, en secondes depuis l’époque Unix.
    pub lie_a: i64,
}

/// L’administration permet-elle kDrive ?
pub(crate) fn active(db: &Connection) -> rusqlite::Result<bool> {
    db.query_row(
        "SELECT enabled FROM integrations WHERE name='kdrive'",
        [],
        |ligne| ligne.get(0),
    )
}

pub(crate) fn activer(db: &Connection, active: bool) -> rusqlite::Result<()> {
    db.execute(
        "UPDATE integrations SET enabled=?1 WHERE name='kdrive'",
        [active],
    )?;
    Ok(())
}

pub(super) fn liaison(db: &Database, compte: i64) -> Result<Option<Liaison>, Error> {
    Ok(db
        .reader()?
        .query_row(
            "SELECT drive_id, drive_name, encrypted_token, linked_at FROM kdrive_links
             WHERE account_id=?1",
            [compte],
            |ligne| {
                Ok(Liaison {
                    drive: ligne.get(0)?,
                    nom: ligne.get(1)?,
                    jeton: ligne.get(2)?,
                    lie_a: ligne.get(3)?,
                })
            },
        )
        .optional()?)
}

/// Lie la boîte à ce kDrive ; une nouvelle liaison remplace l’ancienne.
pub(super) fn lier(
    db: &Database,
    compte: i64,
    drive: i64,
    nom: &str,
    jeton: &[u8],
) -> Result<(), Error> {
    db.writer()?.execute(
        "INSERT INTO kdrive_links(account_id, drive_id, drive_name, encrypted_token, linked_at)
         VALUES(?1, ?2, ?3, ?4, unixepoch())
         ON CONFLICT(account_id) DO UPDATE SET drive_id=excluded.drive_id,
         drive_name=excluded.drive_name, encrypted_token=excluded.encrypted_token,
         linked_at=excluded.linked_at",
        params![compte, drive, nom, jeton],
    )?;
    Ok(())
}

pub(super) fn delier(db: &Database, compte: i64) -> Result<(), Error> {
    db.writer()?
        .execute("DELETE FROM kdrive_links WHERE account_id=?1", [compte])?;
    Ok(())
}
