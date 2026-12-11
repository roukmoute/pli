//! Accès de chaque boîte à l’API des filtres et copie de lecture de ses règles.
use rusqlite::{OptionalExtension, params};
use serde::Serialize;

use crate::{Error, db::Database, infomaniak_api::Filtre};

pub(super) struct Acces {
    pub hebergement: i64,
    /// Jeton d’API chiffré pour cette boîte.
    pub jeton: Vec<u8>,
}

/// Ce que l’écran montre : le Service Mail confié et les règles relues chez l’hébergeur.
#[derive(Default, Serialize)]
pub(super) struct Etat {
    /// Absent tant qu’aucun jeton n’est confié.
    hebergement: Option<i64>,
    regles: Vec<Filtre>,
    /// Dernière relecture réussie, en secondes depuis l’époque Unix.
    relu_a: Option<i64>,
}

pub(super) fn acces(db: &Database, compte: i64) -> Result<Option<Acces>, Error> {
    Ok(db
        .reader()?
        .query_row(
            "SELECT mail_hosting_id,encrypted_token FROM sorting_rules WHERE account_id=?1",
            [compte],
            |r| {
                Ok(Acces {
                    hebergement: r.get(0)?,
                    jeton: r.get(1)?,
                })
            },
        )
        .optional()?)
}

/// Un nouvel accès efface la copie de l’ancien : elle sera relue sous le nouveau.
pub(super) fn confier(
    db: &Database,
    compte: i64,
    hebergement: i64,
    jeton: &[u8],
) -> Result<(), Error> {
    db.writer()?.execute(
        "INSERT INTO sorting_rules(account_id,mail_hosting_id,encrypted_token) VALUES(?1,?2,?3)
         ON CONFLICT(account_id) DO UPDATE SET mail_hosting_id=excluded.mail_hosting_id,
         encrypted_token=excluded.encrypted_token,rules='[]',read_at=NULL",
        params![compte, hebergement, jeton],
    )?;
    Ok(())
}

pub(super) fn oublier(db: &Database, compte: i64) -> Result<(), Error> {
    db.writer()?
        .execute("DELETE FROM sorting_rules WHERE account_id=?1", [compte])?;
    Ok(())
}

pub(super) fn remplacer(db: &Database, compte: i64, regles: &[Filtre]) -> Result<(), Error> {
    db.writer()?.execute(
        "UPDATE sorting_rules SET rules=?2,read_at=unixepoch() WHERE account_id=?1",
        params![compte, serde_json::to_string(regles)?],
    )?;
    Ok(())
}

pub(super) fn etat(db: &Database, compte: i64) -> Result<Etat, Error> {
    let ligne = db
        .reader()?
        .query_row(
            "SELECT mail_hosting_id,rules,read_at FROM sorting_rules WHERE account_id=?1",
            [compte],
            |r| Ok((r.get(0)?, r.get::<_, String>(1)?, r.get(2)?)),
        )
        .optional()?;
    let Some((hebergement, regles, relu_a)) = ligne else {
        return Ok(Etat::default());
    };
    Ok(Etat {
        hebergement: Some(hebergement),
        regles: serde_json::from_str(&regles)?,
        relu_a,
    })
}
