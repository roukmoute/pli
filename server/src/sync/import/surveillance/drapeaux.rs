use crate::{
    Error,
    admin::ImapSession,
    db::Database,
    sync::{imap::command, messages::Mailbox},
};
use async_imap::imap_proto::{AttributeValue, Response};
use rusqlite::{Connection, params};
use std::{collections::BTreeMap, sync::Arc};
use tokio::task::spawn_blocking;

const LOT: u32 = 250;

fn connus(db: &Connection, boite: &Mailbox, apres: u32) -> rusqlite::Result<Vec<(u32, String)>> {
    db.prepare_cached(
        "SELECT uid,flags FROM messages WHERE account_id=?1 AND folder_id=?2 AND uidvalidity=?3
        AND uid>?4 AND NOT moving ORDER BY uid LIMIT ?5",
    )?
    .query_map(
        params![boite.account, boite.folder, boite.validity, apres, LOT],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?
    .collect()
}

// Ignore le drapeau de session Recent et l’ordre choisi par le serveur.
fn durables(mut valeurs: Vec<String>) -> Vec<String> {
    valeurs.retain(|s| !s.eq_ignore_ascii_case(r"\Recent"));
    valeurs.sort_by_key(|s| s.to_ascii_lowercase());
    valeurs
}

fn appliquer(
    db: &mut Connection,
    boite: &Mailbox,
    anciens: Vec<(u32, String)>,
    drapeaux: &BTreeMap<u32, Vec<String>>,
) -> Result<(), Error> {
    let tx = db.transaction()?;
    let condition=" WHERE (account_id,folder_id,uidvalidity,uid,flags)=(?1,?2,?3,?4,?5) AND NOT moving
        AND NOT EXISTS (SELECT 1 FROM operation_messages om WHERE (om.folder_id,om.uidvalidity,om.uid)=(?2,?3,?4)
                        AND om.result='en_attente')";
    {
        let mut retirer = tx.prepare_cached(&format!("DELETE FROM messages{condition}"))?;
        let mut maj = tx.prepare_cached(&format!("UPDATE messages SET flags=?6{condition}"))?;
        for (uid, ancienne) in anciens {
            if let Some(flags) = drapeaux.get(&uid) {
                if *flags != durables(serde_json::from_str(&ancienne)?) {
                    maj.execute(params![
                        boite.account,
                        boite.folder,
                        boite.validity,
                        uid,
                        ancienne,
                        serde_json::to_string(flags)?
                    ])?;
                }
            } else {
                retirer.execute(params![
                    boite.account,
                    boite.folder,
                    boite.validity,
                    uid,
                    ancienne
                ])?;
            }
        }
    }
    tx.commit()?;
    Ok(())
}

pub(super) async fn verifier(
    db: &Arc<Database>,
    session: &mut ImapSession,
    boite: &Mailbox,
) -> Result<(), Error> {
    let mut apres = 0;
    loop {
        let lecteur = db.clone();
        let portee = boite.clone();
        let anciens = spawn_blocking(move || -> Result<_, Error> {
            Ok(connus(&*lecteur.reader()?, &portee, apres)?)
        })
        .await??;
        let Some((fin, _)) = anciens.last() else {
            return Ok(());
        };
        apres = *fin;
        let ids = anciens
            .iter()
            .map(|(uid, _)| uid.to_string())
            .collect::<Vec<_>>()
            .join(",");
        let mut drapeaux = BTreeMap::new();
        command(session, &format!("UID FETCH {ids} (UID FLAGS)"), |rep| {
            if let Response::Fetch(_, attrs) = rep {
                let uid = attrs.iter().find_map(|a| {
                    if let AttributeValue::Uid(uid) = a {
                        Some(*uid)
                    } else {
                        None
                    }
                });
                let flags = attrs.iter().find_map(|a| {
                    if let AttributeValue::Flags(f) = a {
                        Some(f)
                    } else {
                        None
                    }
                });
                if let Some(uid) = uid {
                    let flags = flags.ok_or("Réponse FLAGS incomplète.")?;
                    drapeaux.insert(
                        uid,
                        durables(flags.iter().map(ToString::to_string).collect()),
                    );
                }
            }
            Ok(())
        })
        .await?;
        let ecriture = db.clone();
        let portee = boite.clone();
        spawn_blocking(move || appliquer(&mut *ecriture.writer()?, &portee, anciens, &drapeaux))
            .await??;
    }
}

#[cfg(test)]
mod lecture_des_drapeaux;
