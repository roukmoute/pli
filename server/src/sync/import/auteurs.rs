//! À la reconnexion, reprendre uniquement les lettres de Réception encore
//! indexées sous l’adresse du relais. Une lettre identifiée sort de cet index.

use async_imap::imap_proto::Response;
use rusqlite::{Connection, OptionalExtension, params};
use tokio::task::spawn_blocking;

use super::{BATCH_SIZE, Context, ImapSession, Mailbox, Priorite, command, header, messages};
use crate::Error;

#[cfg(test)]
mod tri_des_transferts;

type Transfert = (u32, String, String);

fn candidats(db: &Connection, boite: &Mailbox, de: &str, apres: u32) -> Result<Vec<u32>, Error> {
    let uids = db
        .prepare_cached(
            "SELECT uid FROM messages WHERE account_id=?1 AND sender_address=?2
         AND folder_id=?3 AND uidvalidity=?4 AND uid>?5 AND uid<?6 AND NOT moving
         ORDER BY uid LIMIT ?7",
        )?
        .query_map(
            params![
                boite.account,
                de,
                boite.folder,
                boite.validity,
                apres,
                boite.next,
                BATCH_SIZE as i64
            ],
            |r| r.get(0),
        )?
        .collect::<rusqlite::Result<_>>()?;
    Ok(uids)
}

fn enregistrer(db: &mut Connection, boite: &Mailbox, lettres: &[Transfert]) -> Result<(), Error> {
    let tx = db.transaction()?;
    for (uid, relais, auteur) in lettres {
        // La lettre peut avoir quitté la boîte entre la sélection et la réponse IMAP.
        let a_trier = tx
            .prepare_cached(
                "UPDATE messages SET sender_address=?6 WHERE account_id=?1 AND folder_id=?2
             AND uidvalidity=?3 AND uid=?4 AND sender_address=?5 AND NOT moving
             RETURNING NOT placed",
            )?
            .query_row(
                params![
                    boite.account,
                    boite.folder,
                    boite.validity,
                    uid,
                    relais,
                    auteur
                ],
                |r| r.get::<_, bool>(0),
            )
            .optional()?;
        if a_trier == Some(true) {
            messages::proposer(&tx, boite, *uid, auteur)?;
        }
    }
    tx.commit()?;
    Ok(())
}

async fn relire(
    context: &Context,
    session: &mut ImapSession,
    uids: &[u32],
) -> Result<Vec<Transfert>, Error> {
    let liste = uids
        .iter()
        .map(u32::to_string)
        .collect::<Vec<_>>()
        .join(",");
    let mut lettres = Vec::new();
    command(session, &context.relais.rattrapage(&liste), |reponse| {
        if let Response::Fetch(_, attrs) = reponse
            && let Some(transfert) = header::transfert(attrs, &context.relais)
            && uids.contains(&transfert.0)
        {
            lettres.push(transfert);
        }
        Ok(())
    })
    .await?;
    Ok(lettres)
}

pub(super) async fn rattraper(
    context: &Context,
    session: &mut ImapSession,
    boite: &Mailbox,
) -> Result<(), Error> {
    if !boite.inbox {
        return Ok(());
    }
    for relais in context.relais.adresses() {
        let mut apres = 0;
        loop {
            let (db, cible, de) = (context.db.clone(), boite.clone(), relais.clone());
            let uids =
                spawn_blocking(move || candidats(&*db.reader()?, &cible, &de, apres)).await??;
            let Some(&dernier) = uids.last() else { break };
            context
                .priorites
                .tour(boite.account, Priorite::Indexation)
                .await;
            let lettres = relire(context, session, &uids).await?;
            let (db, cible) = (context.db.clone(), boite.clone());
            spawn_blocking(move || enregistrer(&mut *db.writer()?, &cible, &lettres)).await??;
            apres = dernier;
        }
    }
    Ok(())
}
