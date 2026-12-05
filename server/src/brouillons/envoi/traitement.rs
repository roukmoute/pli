//! Transitions durables. Une tentative SMTP interrompue ne retourne jamais dans la file de soumission.

use super::file;
use crate::{Error, brouillons::pieces, db::Database};
use rusqlite::{OptionalExtension, params};

pub(crate) struct Travail {
    pub id: String,
    pub etat: String,
    pub message_id: String,
    pub adresse: String,
    pub destinataires: Vec<String>,
    pub cci: Vec<u8>,
    pub mime: Vec<u8>,
}

pub(crate) fn reprendre(db: &Database) -> Result<Vec<i64>, Error> {
    let mut conn = db.writer()?;
    let tx = conn.transaction()?;
    tx.execute(
        "UPDATE outbox SET state='incertain' WHERE state='tentative'",
        [],
    )?;
    let comptes = tx
        .prepare("SELECT DISTINCT account_id FROM outbox WHERE state IN ('en_attente','accepte')")?
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    tx.commit()?;
    Ok(comptes)
}

pub(crate) fn prochain(db: &Database, compte: i64) -> Result<Option<Travail>, Error> {
    let conn = db.reader()?;
    let ligne = conn.query_row(
        "SELECT id,state,message_id,sender,recipients,blind_header,mime FROM outbox
         WHERE account_id=?1 AND (state='en_attente' OR (state='accepte' AND next_copy<=unixepoch()))
         ORDER BY CASE state WHEN 'en_attente' THEN 0 ELSE 1 END,rowid LIMIT 1",
        [compte],
        |r| {
            let destinataires: String = r.get(4)?;
            let travail = Travail {
                id: r.get(0)?, etat: r.get(1)?, message_id: r.get(2)?,
                adresse: r.get(3)?, destinataires: Vec::new(), cci: r.get(5)?, mime: r.get(6)?,
            };
            Ok((destinataires, travail))
        },
    ).optional()?;
    ligne
        .map(|(json, mut travail)| {
            travail.destinataires = serde_json::from_str(&json)?;
            Ok(travail)
        })
        .transpose()
}

pub(crate) fn tentative(db: &Database, compte: i64, id: &str) -> Result<bool, Error> {
    Ok(db.writer()?.execute(
        "UPDATE outbox SET state='tentative' WHERE account_id=?1 AND id=?2 AND state='en_attente'",
        params![compte, id],
    )? == 1)
}

pub(crate) fn terminer_smtp(db: &Database, compte: i64, id: &str, etat: &str) -> Result<(), Error> {
    db.writer()?.execute(
        "UPDATE outbox SET state=?3 WHERE account_id=?1 AND id=?2 AND state IN ('tentative','incertain')",
        params![compte,id,etat],
    )?;
    Ok(())
}

pub(crate) fn reserver_copie(db: &Database, compte: i64, id: &str) -> Result<bool, Error> {
    Ok(db.writer()?.execute(
        "UPDATE outbox SET next_copy=unixepoch()+180
         WHERE account_id=?1 AND id=?2 AND state='accepte' AND next_copy<=unixepoch()",
        params![compte, id],
    )? == 1)
}

pub(crate) fn differer(db: &Database, compte: i64, id: &str) -> Result<(), Error> {
    db.writer()?.execute(
        "UPDATE outbox SET next_copy=unixepoch()+10 WHERE account_id=?1 AND id=?2 AND state='accepte'",
        params![compte,id],
    )?;
    Ok(())
}

pub(crate) fn copies_en_attente(db: &Database, compte: i64) -> Result<bool, Error> {
    Ok(db.reader()?.query_row(
        "SELECT EXISTS(SELECT 1 FROM outbox WHERE account_id=?1 AND state='accepte')",
        [compte],
        |r| r.get(0),
    )?)
}

pub(crate) fn classer(db: &Database, compte: i64, id: &str) -> Result<(), Error> {
    let mut writer = db.writer()?;
    let tx = writer.transaction()?;
    let ligne = tx.query_row(
        "UPDATE outbox SET state='classe',mime=NULL,blind_header=x'',recipients='[]'
         WHERE account_id=?1 AND id=?2 AND state='accepte' RETURNING draft_id,draft_version,attachments",
         params![compte,id],
        |r| Ok((r.get::<_,String>(0)?,r.get::<_,u32>(1)?,r.get::<_,String>(2)?)),
    ).optional()?;
    let mut emplacements = Vec::new();
    if let Some((brouillon, version, fichiers)) = ligne
        && file::pieces(&tx, compte, &brouillon)? == fichiers
    {
        let retire = tx.execute(
            "UPDATE drafts SET deleted=1,version=version+1,deposit='en_attente'
             WHERE account_id=?1 AND id=?2 AND version=?3 AND NOT deleted",
            params![compte, brouillon, version],
        )?;
        if retire == 1 {
            emplacements = pieces::detacher(&tx, compte, &brouillon)?;
        }
    }
    tx.commit()?;
    for f in emplacements {
        pieces::effacer(db, &f);
    }
    Ok(())
}
