//! Transitions durables. Une tentative SMTP interrompue après l’envoi de la lettre ne
//! retourne jamais d’elle-même dans la file de soumission : elle est à vérifier.

use super::{
    file,
    issue::{Echec, Issue},
};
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

/// Au redémarrage, la trace de chaque tentative interrompue décide : une lettre qui
/// n’est pas partie vers le relais repart, une lettre partie est à vérifier.
pub(crate) fn reprendre(db: &Database) -> Result<Vec<i64>, Error> {
    let mut conn = db.writer()?;
    let tx = conn.transaction()?;
    tx.execute(
        "UPDATE outbox SET state=CASE WHEN data_sent THEN 'incertain' ELSE 'en_attente' END
         WHERE state='tentative'",
        [],
    )?;
    let comptes = tx
        .prepare(
            "SELECT DISTINCT account_id FROM outbox
             WHERE state IN ('en_attente','accepte','incertain')",
        )?
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    tx.commit()?;
    Ok(comptes)
}

/// Prochain travail du compte : une soumission due, une copie à classer ou un envoi
/// à vérifier dans Envoyés.
pub(crate) fn prochain(db: &Database, compte: i64) -> Result<Option<Travail>, Error> {
    let conn = db.reader()?;
    let ligne = conn
        .query_row(
            "SELECT id,state,message_id,sender,recipients,blind_header,mime FROM outbox
         WHERE account_id=?1 AND ((state='en_attente' AND next_attempt<=unixepoch())
           OR (state IN ('accepte','incertain') AND next_copy<=unixepoch()))
         ORDER BY CASE state WHEN 'en_attente' THEN 0 ELSE 1 END,rowid LIMIT 1",
            [compte],
            |r| {
                let destinataires: String = r.get(4)?;
                let travail = Travail {
                    id: r.get(0)?,
                    etat: r.get(1)?,
                    message_id: r.get(2)?,
                    adresse: r.get(3)?,
                    destinataires: Vec::new(),
                    cci: r.get(5)?,
                    mime: r.get(6)?,
                };
                Ok((destinataires, travail))
            },
        )
        .optional()?;
    ligne
        .map(|(json, mut travail)| {
            travail.destinataires = serde_json::from_str(&json)?;
            Ok(travail)
        })
        .transpose()
}

pub(crate) fn tentative(db: &Database, compte: i64, id: &str) -> Result<bool, Error> {
    Ok(db.writer()?.execute(
        "UPDATE outbox SET state='tentative',data_sent=0
         WHERE account_id=?1 AND id=?2 AND state='en_attente'",
        params![compte, id],
    )? == 1)
}

/// Trace d’une tentative : la lettre part vers le relais.
pub(crate) fn donnees_envoyees(db: &Database, compte: i64, id: &str) -> Result<(), Error> {
    db.writer()?.execute(
        "UPDATE outbox SET data_sent=1 WHERE account_id=?1 AND id=?2 AND state='tentative'",
        params![compte, id],
    )?;
    Ok(())
}

/// Enregistre l’issue d’une tentative. Un refus temporaire repousse l’essai suivant :
/// une minute, puis quatre fois plus à chaque fois. Le cinquième refus est définitif.
pub(crate) fn conclure(db: &Database, compte: i64, id: &str, issue: &Issue) -> Result<(), Error> {
    let (etat, echec, reponses) = match issue {
        Issue::Acceptee(r) => ("accepte", None, r),
        Issue::Incertaine(r) => ("incertain", None, r),
        Issue::Refusee(e, r) => ("refuse", Some(e.nom()), r),
    };
    db.writer()?.execute(
        "UPDATE outbox SET
           state=CASE WHEN ?4=?6 AND attempts<4 THEN 'en_attente' ELSE ?3 END,
           next_attempt=CASE WHEN ?4=?6 THEN unixepoch()+60*(1<<(2*attempts)) ELSE next_attempt END,
           attempts=attempts+1,failure=?4,responses=?5,next_copy=0
         WHERE account_id=?1 AND id=?2 AND state='tentative'",
        params![
            compte,
            id,
            etat,
            echec,
            serde_json::to_string(reponses)?,
            Echec::Temporaire.nom()
        ],
    )?;
    Ok(())
}

/// Réserve la recherche d’un envoi à vérifier. Sans nouvelle demande, elle n’est pas
/// renouvelée : la consultation du reçu la relance, au plus toutes les cinq secondes.
pub(crate) fn reserver_verification(db: &Database, compte: i64, id: &str) -> Result<bool, Error> {
    Ok(db.writer()?.execute(
        "UPDATE outbox SET next_copy=unixepoch()+5
         WHERE account_id=?1 AND id=?2 AND state='incertain' AND next_copy<=unixepoch()",
        params![compte, id],
    )? == 1)
}

/// La lettre à vérifier est dans Envoyés : le relais l’avait donc acceptée.
pub(crate) fn retrouve(db: &Database, compte: i64, id: &str) -> Result<(), Error> {
    db.writer()?.execute(
        "UPDATE outbox SET state='accepte',next_copy=0
         WHERE account_id=?1 AND id=?2 AND state='incertain'",
        params![compte, id],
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

/// Une copie attend son classement, ou une soumission son prochain essai.
pub(crate) fn envois_a_reprendre(db: &Database, compte: i64) -> Result<bool, Error> {
    Ok(db.reader()?.query_row(
        "SELECT EXISTS(SELECT 1 FROM outbox WHERE account_id=?1
           AND (state='accepte' OR (state='en_attente' AND next_attempt>unixepoch())))",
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
