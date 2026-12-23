//! Transitions durables. Une tentative SMTP interrompue après l’envoi de la lettre ne
//! retourne jamais d’elle-même dans la file de soumission : elle est à vérifier.

use super::{
    file,
    issue::{Echec, Issue},
};
use crate::{Error, brouillons::pieces, db::Database};
use rusqlite::{OptionalExtension, Transaction, params};

pub(crate) struct Travail {
    pub id: String,
    pub automatique: bool,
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
            "SELECT id,state,message_id,sender,recipients,blind_header,mime,automatic FROM outbox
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
                    automatique: r.get(7)?,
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

// Transition d’un envoi du compte, d’un état à un autre. Vrai si elle a eu lieu.
fn passer(db: &Database, compte: i64, id: &str, transition: &str) -> Result<bool, Error> {
    Ok(db.writer()?.execute(
        &format!("UPDATE outbox SET {transition} AND account_id=?1 AND id=?2"),
        params![compte, id],
    )? == 1)
}

/// Prend en charge une soumission due. Ce passage et l’annulation s’excluent : chacun ne
/// touche qu’un envoi encore en attente, sous le verrou d’écriture de la base.
pub(crate) fn tentative(db: &Database, compte: i64, id: &str) -> Result<bool, Error> {
    passer(
        db,
        compte,
        id,
        "state='tentative',data_sent=0 WHERE state='en_attente' AND next_attempt<=unixepoch()",
    )
}

/// Trace d’une tentative : la lettre part vers le relais.
pub(crate) fn donnees_envoyees(db: &Database, compte: i64, id: &str) -> Result<(), Error> {
    if !passer(db, compte, id, "data_sent=1 WHERE state='tentative'")? {
        return Err("Envoi annulé avant la remise.".into());
    }
    Ok(())
}

/// Enregistre l’issue d’une tentative. Un refus temporaire repousse l’essai suivant :
/// une minute, puis quatre fois plus à chaque fois. Le cinquième refus est définitif.
/// Un envoi accepté apprend au compte ses destinataires acceptés.
pub(crate) fn conclure(db: &Database, compte: i64, id: &str, issue: &Issue) -> Result<(), Error> {
    let (etat, echec, reponses) = match issue {
        Issue::Acceptee(r) => ("accepte", None, r),
        Issue::Incertaine(r) => ("incertain", None, r),
        Issue::Refusee(e, r) => ("refuse", Some(e.nom()), r),
    };
    let mut ecriture = db.writer()?;
    let tx = ecriture.transaction()?;
    let conclue = tx.execute(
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
    )? == 1;
    // Une tentative déjà conclue ne compte pas deux fois ses destinataires.
    if conclue && matches!(issue, Issue::Acceptee(_)) {
        retenir(&tx, compte, id)?;
    }
    tx.commit()?;
    Ok(())
}

/// Destinataires que le relais a acceptés pour cet envoi, d’après ses réponses gardées : ils
/// rejoignent les suggestions du compte, avec le nom non vide que leur donnait le brouillon.
fn retenir(tx: &Transaction<'_>, compte: i64, id: &str) -> Result<(), Error> {
    tx.execute(
        "INSERT INTO sent_recipients(account_id,address,name,last_sent,sent_count)
         SELECT ?1, a.address,
                (SELECT nullif(trim(json_extract(c.value,'$.name')),'')
                 FROM outbox o JOIN drafts d ON (d.account_id,d.id)=(o.account_id,o.draft_id),
                      json_each(d.recipients) g,
                      json_each(CASE WHEN g.type='array' THEN g.value ELSE '[]' END) c
                 WHERE (o.account_id,o.id)=(?1,?2) AND c.type='object'
                   AND lower(json_extract(c.value,'$.address'))=a.address
                 LIMIT 1),
                unixepoch(), 1
         FROM (SELECT DISTINCT lower(json_extract(r.value,'$.adresse')) AS address
               FROM outbox o, json_each(o.responses) r
               WHERE (o.account_id,o.id)=(?1,?2) AND NOT o.automatic
                 AND json_extract(r.value,'$.code')/100=2) a
         WHERE a.address IS NOT NULL
         ON CONFLICT(account_id,address) DO UPDATE SET name=coalesce(excluded.name,name),
           last_sent=excluded.last_sent, sent_count=sent_count+1",
        params![compte, id],
    )?;
    Ok(())
}

/// Réserve la recherche d’un envoi à vérifier. Sans nouvelle demande, elle n’est pas
/// renouvelée : la consultation du reçu la relance, au plus toutes les cinq secondes.
pub(crate) fn reserver_verification(db: &Database, compte: i64, id: &str) -> Result<bool, Error> {
    passer(
        db,
        compte,
        id,
        "next_copy=unixepoch()+5 WHERE state='incertain' AND next_copy<=unixepoch()",
    )
}

/// La lettre à vérifier est dans Envoyés : le relais l’avait donc acceptée, avec les
/// destinataires dont il avait accepté l’adresse.
pub(crate) fn retrouve(db: &Database, compte: i64, id: &str) -> Result<(), Error> {
    let mut ecriture = db.writer()?;
    let tx = ecriture.transaction()?;
    let retrouvee = tx.execute(
        "UPDATE outbox SET state='accepte',next_copy=0
         WHERE state='incertain' AND account_id=?1 AND id=?2",
        params![compte, id],
    )? == 1;
    if retrouvee {
        retenir(&tx, compte, id)?;
    }
    tx.commit()?;
    Ok(())
}

pub(crate) fn reserver_copie(db: &Database, compte: i64, id: &str) -> Result<bool, Error> {
    passer(
        db,
        compte,
        id,
        "next_copy=unixepoch()+180 WHERE state='accepte' AND next_copy<=unixepoch()",
    )
}

pub(crate) fn differer(db: &Database, compte: i64, id: &str) -> Result<(), Error> {
    passer(
        db,
        compte,
        id,
        "next_copy=unixepoch()+10 WHERE state='accepte'",
    )
    .map(drop)
}

/// Une copie attend encore son classement dans Envoyés.
pub(crate) fn copies_a_reprendre(db: &Database, compte: i64) -> Result<bool, Error> {
    Ok(db.reader()?.query_row(
        "SELECT EXISTS(SELECT 1 FROM outbox WHERE account_id=?1 AND state='accepte')",
        [compte],
        |r| r.get(0),
    )?)
}

/// Secondes avant la prochaine soumission due du compte : une échéance, la fin d’un délai
/// d’annulation ou le report d’un refus temporaire.
pub(crate) fn prochaine_echeance(db: &Database, compte: i64) -> Result<Option<i64>, Error> {
    Ok(db.reader()?.query_row(
        "SELECT min(next_attempt)-unixepoch() FROM outbox
         WHERE account_id=?1 AND state='en_attente' AND next_attempt>unixepoch()",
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
