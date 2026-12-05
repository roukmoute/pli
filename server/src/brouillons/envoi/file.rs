//! Mise en file atomique du contenu figé. Les clés HTTP désignent durablement leur reçu.

use super::{Demande, Obstacle, Recu, contenu};
use crate::{
    Error,
    brouillons::stockage,
    db::Database,
    lecture::{Cle, situer},
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};

pub(super) fn pieces(conn: &Connection, compte: i64, id: &str) -> rusqlite::Result<String> {
    conn.query_row(
        "SELECT json_group_array(json_array(id,name,media_type,size,received) ORDER BY id)
         FROM draft_attachments WHERE account_id=?1 AND draft_id=?2",
        params![compte, id],
        |r| r.get(0),
    )
}

pub(super) fn lire(conn: &Connection, compte: i64, id: &str) -> rusqlite::Result<Option<Recu>> {
    conn.query_row(
        "SELECT o.id,o.state FROM send_requests r JOIN outbox o
         ON (o.account_id,o.id)=(r.account_id,r.send_id) WHERE r.account_id=?1 AND r.operation=?2",
        params![compte, id],
        |r| {
            Ok(Recu {
                id: r.get(0)?,
                etat: r.get(1)?,
            })
        },
    )
    .optional()
}

fn associer(conn: &Connection, compte: i64, operation: &str, id: &str) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO send_requests VALUES(?1,?2,?3)",
        params![compte, operation, id],
    )?;
    Ok(())
}

fn existant(
    conn: &Connection,
    compte: i64,
    id: &str,
    demande: &Demande,
) -> Result<Option<Issue>, Error> {
    let precedent = conn
        .query_row(
            "SELECT o.draft_id,o.id,o.state FROM send_requests r JOIN outbox o
         ON (o.account_id,o.id)=(r.account_id,r.send_id) WHERE r.account_id=?1 AND r.operation=?2",
            params![compte, demande.operation],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    Recu {
                        id: r.get(1)?,
                        etat: r.get(2)?,
                    },
                ))
            },
        )
        .optional()?;
    if let Some((source, recu)) = precedent {
        return Ok(Some(if source == id {
            Issue::EnFile(recu)
        } else {
            Issue::Refus(Obstacle::Cle)
        }));
    }
    let trouve = conn
        .query_row(
            "WITH candidats AS (
               SELECT id, state, draft_version, rowid AS rang,
                      (attachments=?4 OR NOT EXISTS (
                        SELECT 1 FROM drafts WHERE account_id=?1 AND id=?2 AND NOT deleted
                      )) AS memes_pieces
               FROM outbox WHERE account_id=?1 AND draft_id=?2
             ) SELECT id,state,draft_version,memes_pieces FROM candidats
               WHERE state IN ('en_attente','tentative','accepte','incertain')
                  OR (draft_version=?3 AND memes_pieces)
               ORDER BY rang DESC LIMIT 1",
            params![
                compte,
                id,
                demande.version_attendue,
                pieces(conn, compte, id)?
            ],
            |r| {
                Ok((
                    Recu {
                        id: r.get(0)?,
                        etat: r.get(1)?,
                    },
                    r.get::<_, u32>(2)?,
                    r.get::<_, bool>(3)?,
                ))
            },
        )
        .optional()?;
    let Some((recu, version, memes_pieces)) = trouve else {
        return Ok(None);
    };
    if version != demande.version_attendue || !memes_pieces {
        return Ok(Some(Issue::Refus(Obstacle::Occupe)));
    }
    associer(conn, compte, &demande.operation, &recu.id)?;
    Ok(Some(Issue::EnFile(recu)))
}

pub(super) enum Issue {
    EnFile(Recu),
    Refus(Obstacle),
    // Un transfert préparé par une ancienne version désigne encore ses pièces à distance.
    Source(Cle, String),
}

pub(super) struct ContenuFige {
    message_id: String,
    pieces: String,
    lettre: contenu::Lettre,
}

pub(super) fn figer(
    db: &Database,
    compte: i64,
    id: &str,
    adresse: &str,
    demande: &Demande,
    ancienne: Option<Vec<u8>>,
) -> Result<Result<ContenuFige, Issue>, Error> {
    let reader = db.reader()?;
    let tx = reader.unchecked_transaction()?;
    let Some(b) = stockage::lire(&tx, compte, id)? else {
        return Ok(Err(Issue::Refus(Obstacle::Absent)));
    };
    if b.version != demande.version_attendue {
        return Ok(Err(Issue::Refus(Obstacle::Version)));
    }
    let destinataires = match contenu::valider(&b, adresse, demande.confirmer_sans_objet) {
        Ok(d) => d,
        Err(e) => return Ok(Err(Issue::Refus(e))),
    };
    let source = contenu::source(&tx, compte, &b)?.or(ancienne);
    if source.is_none() && !b.pieces_reprises.is_empty() {
        let cle = b.origine.as_ref().and_then(|o| Cle::lire(&o.message));
        if let Some(cle) = cle
            && let Some(lieu) = situer(&tx, compte, cle)?
        {
            return Ok(Err(Issue::Source(cle, lieu.chemin)));
        }
        return Ok(Err(Issue::Refus(Obstacle::Pieces)));
    }
    let message_id: String = tx.query_row(
        "SELECT lower(hex(randomblob(16))) || '@' || substr(?1,instr(?1,'@')+1)",
        [adresse],
        |r| r.get(0),
    )?;
    let pieces = pieces(&tx, compte, id)?;
    Ok(
        contenu::composer(db, &b, source.as_deref(), &message_id, destinataires)
            .map(|lettre| ContenuFige {
                message_id,
                pieces,
                lettre,
            })
            .map_err(Issue::Refus),
    )
}

pub(super) fn inscrire(
    db: &Database,
    compte: i64,
    id: &str,
    adresse: &str,
    demande: &Demande,
    ancienne: Option<Vec<u8>>,
) -> Result<Issue, Error> {
    {
        let mut conn = db.writer()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if let Some(issue) = existant(&tx, compte, id, demande)? {
            tx.commit()?;
            return Ok(issue);
        }
    }
    // Le décodage MIME et la lecture des fichiers ne monopolisent pas l’écriture de la base.
    let fige = match figer(db, compte, id, adresse, demande, ancienne)? {
        Ok(f) => f,
        Err(issue) => return Ok(issue),
    };
    mettre_en_file(db, compte, id, adresse, demande, fige)
}

/// Compare de nouveau la version et les pièces sous le verrou d’écriture, puis publie le reçu.
pub(super) fn mettre_en_file(
    db: &Database,
    compte: i64,
    id: &str,
    adresse: &str,
    demande: &Demande,
    fige: ContenuFige,
) -> Result<Issue, Error> {
    let mut conn = db.writer()?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if let Some(issue) = existant(&tx, compte, id, demande)? {
        tx.commit()?;
        return Ok(issue);
    }
    let version: Option<u32> = tx
        .query_row(
            "SELECT version FROM drafts WHERE account_id=?1 AND id=?2 AND NOT deleted",
            params![compte, id],
            |r| r.get(0),
        )
        .optional()?;
    if version != Some(demande.version_attendue) || pieces(&tx, compte, id)? != fige.pieces {
        return Ok(Issue::Refus(Obstacle::Version));
    }
    tx.execute(
        "INSERT INTO outbox(account_id,id,draft_id,draft_version,message_id,sender,recipients,blind_header,mime,attachments)
        VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
        params![compte,demande.operation,id,demande.version_attendue,fige.message_id,adresse,
            serde_json::to_string(&fige.lettre.destinataires)?,fige.lettre.cci,fige.lettre.mime,fige.pieces,],
    )?;
    associer(&tx, compte, &demande.operation, &demande.operation)?;
    tx.commit()?;
    Ok(Issue::EnFile(Recu {
        id: demande.operation.clone(),
        etat: "en_attente".into(),
    }))
}
