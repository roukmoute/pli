//! Mise en file atomique du contenu figé. Les clés HTTP désignent durablement leur reçu.

use super::{Demande, Envoi, Obstacle, Recu, contenu};
use crate::{
    Error,
    brouillons::stockage,
    db::Database,
    identites::stockage as identites,
    lecture::{Cle, situer},
};
use rusqlite::{Connection, OptionalExtension, Row, TransactionBehavior, params, types::Type};

pub(super) fn pieces(conn: &Connection, compte: i64, id: &str) -> rusqlite::Result<String> {
    conn.query_row(
        "SELECT json_group_array(json_array(id,name,media_type,size,received) ORDER BY id)
         FROM draft_attachments WHERE account_id=?1 AND draft_id=?2",
        params![compte, id],
        |r| r.get(0),
    )
}

// Colonnes d’un reçu : la réponse du relais à chaque destinataire, la classe d’un refus
// et l’heure du prochain essai d’un envoi ajourné.
const RECU: &str = "o.id,o.state,o.responses,o.failure,
    CASE WHEN o.state='en_attente' AND o.failure IS NOT NULL THEN o.next_attempt END";

fn json<T: serde::de::DeserializeOwned>(r: &Row, i: usize) -> rusqlite::Result<T> {
    serde_json::from_str(&r.get::<_, String>(i)?)
        .map_err(|e| rusqlite::Error::FromSqlConversionFailure(i, Type::Text, Box::new(e)))
}

fn recu(r: &Row, i: usize) -> rusqlite::Result<Recu> {
    Ok(Recu {
        id: r.get(i)?,
        etat: r.get(i + 1)?,
        destinataires: json(r, i + 2)?,
        echec: r.get(i + 3)?,
        prochain_essai: r.get(i + 4)?,
    })
}

pub(super) fn lire(conn: &Connection, compte: i64, id: &str) -> rusqlite::Result<Option<Recu>> {
    conn.query_row(
        &format!(
            "SELECT {RECU} FROM send_requests r JOIN outbox o
             ON (o.account_id,o.id)=(r.account_id,r.send_id) WHERE r.account_id=?1 AND r.operation=?2"
        ),
        params![compte, id],
        |r| recu(r, 0),
    )
    .optional()
}

/// Derniers envois du compte, du plus récent au plus ancien.
pub(super) fn liste(conn: &Connection, compte: i64) -> rusqlite::Result<Vec<Envoi>> {
    conn.prepare(&format!(
        "SELECT {RECU},o.subject,o.created_at,o.recipients FROM outbox o
         WHERE o.account_id=?1 ORDER BY o.rowid DESC LIMIT 50"
    ))?
    .query_map([compte], |r| {
        Ok(Envoi {
            recu: recu(r, 0)?,
            objet: r.get(5)?,
            date: r.get(6)?,
            adresses: json(r, 7)?,
        })
    })?
    .collect()
}

/// Un envoi qui repart du début : nouvelle série d’essais, sans trace ni réponse.
const REPARTIR: &str = "state='en_attente',attempts=0,next_attempt=0,data_sent=0,
    failure=NULL,responses='[]',next_copy=0";

/// Décide d’un envoi à vérifier. Un envoi dans un autre état reste tel quel.
pub(super) fn decider(
    db: &Database,
    compte: i64,
    operation: &str,
    renvoyer: bool,
) -> Result<Option<Recu>, Error> {
    let conn = db.writer()?;
    // Un renvoi repart du début, sous le même Message-ID ; une confirmation classe la lettre.
    let decision = if renvoyer {
        REPARTIR
    } else {
        "state='accepte',next_copy=0"
    };
    conn.execute(
        &format!(
            "UPDATE outbox SET {decision} WHERE account_id=?1 AND state='incertain'
               AND id=(SELECT send_id FROM send_requests WHERE account_id=?1 AND operation=?2)"
        ),
        params![compte, operation],
    )?;
    Ok(lire(&conn, compte, operation)?)
}

/// Fil que la lettre sortira de « Répondre plus tard » si la demande le veut : celui où se
/// lit maintenant la lettre à laquelle répond le brouillon, sinon celui retenu quand la
/// réponse a été préparée. Le serveur le déduit du brouillon : la demande ne désigne aucun fil.
fn fil_a_sortir(
    conn: &Connection,
    compte: i64,
    id: &str,
    demande: &Demande,
) -> rusqlite::Result<Option<String>> {
    if !demande.sortir_de_la_pile {
        return Ok(None);
    }
    let Some((origine, fil)) = conn
        .query_row(
            "SELECT origin,origin_thread FROM drafts WHERE account_id=?1 AND id=?2",
            params![compte, id],
            |r| Ok((r.get::<_, Option<String>>(0)?, r.get(1)?)),
        )
        .optional()?
    else {
        return Ok(None);
    };
    if let Some(cle) = origine.as_deref().and_then(Cle::lire)
        && let Some(lieu) = situer(conn, compte, cle)?
    {
        return Ok(Some(lieu.fil));
    }
    Ok(fil)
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
            &format!(
                "SELECT o.draft_id,{RECU} FROM send_requests r JOIN outbox o
                 ON (o.account_id,o.id)=(r.account_id,r.send_id) WHERE r.account_id=?1 AND r.operation=?2"
            ),
            params![compte, demande.operation],
            |r| Ok((r.get::<_, String>(0)?, recu(r, 1)?)),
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
                    Recu::nouveau(r.get(0)?, r.get(1)?),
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
    // Une nouvelle demande relance un envoi refusé, sous le même Message-ID.
    let relance = conn.execute(
        &format!(
            "UPDATE outbox SET {REPARTIR},release_thread=coalesce(?3,release_thread)
             WHERE account_id=?1 AND id=?2 AND state='refuse'"
        ),
        params![compte, recu.id, fil_a_sortir(conn, compte, id, demande)?],
    )?;
    let recu = match relance {
        0 => recu,
        _ => Recu::nouveau(recu.id, "en_attente".into()),
    };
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
    objet: String,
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
    let propres: Vec<String> = identites::lister(&tx, compte)?
        .into_iter()
        .map(|i| i.adresse)
        .collect();
    let destinataires = match contenu::valider(&b, &propres, demande.confirmer_sans_objet) {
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
                objet: b.objet.clone(),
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
        "INSERT INTO outbox(account_id,id,draft_id,draft_version,message_id,sender,recipients,blind_header,mime,attachments,subject,release_thread,created_at)
        VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,unixepoch())",
        params![compte,demande.operation,id,demande.version_attendue,fige.message_id,adresse,
            serde_json::to_string(&fige.lettre.destinataires)?,fige.lettre.cci,fige.lettre.mime,fige.pieces,fige.objet,
            fil_a_sortir(&tx, compte, id, demande)?],
    )?;
    associer(&tx, compte, &demande.operation, &demande.operation)?;
    tx.commit()?;
    Ok(Issue::EnFile(Recu::nouveau(
        demande.operation.clone(),
        "en_attente".into(),
    )))
}
