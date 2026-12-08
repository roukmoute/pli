use crate::{
    Error,
    admin::ImapSession,
    db::Database,
    sync::{imap::command, messages::Mailbox},
};
use async_imap::imap_proto::{AttributeValue, MailboxDatum, Response};
use rusqlite::{Connection, OptionalExtension, params};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};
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

// UID, indicateurs et MODSEQ d’une réponse FETCH.
type Releve = (u32, Vec<String>, Option<u64>);

fn relever(reponse: &Response) -> Result<Option<Releve>, Error> {
    let Response::Fetch(_, attrs) = reponse else {
        return Ok(None);
    };
    let mut uid = None;
    let mut flags = None;
    let mut modseq = None;
    for attr in attrs {
        match attr {
            AttributeValue::Uid(u) => uid = Some(*u),
            AttributeValue::Flags(f) => flags = Some(f),
            AttributeValue::ModSeq(m) => modseq = Some(*m),
            _ => {}
        }
    }
    let Some(uid) = uid else {
        return Ok(None);
    };
    let flags = flags.ok_or("Réponse FLAGS incomplète.")?;
    Ok(Some((
        uid,
        durables(flags.iter().map(ToString::to_string).collect()),
        modseq,
    )))
}

const GENERATION: &str = "account_id=?1 AND id=?2 AND coalesce(rebuild_uidvalidity,uidvalidity)=?3";

fn modseq_connu(db: &Database, boite: &Mailbox) -> Result<Option<i64>, Error> {
    Ok(db
        .reader()?
        .query_row(
            &format!("SELECT modseq FROM folders WHERE {GENERATION}"),
            params![boite.account, boite.folder, boite.validity],
            |r| r.get(0),
        )
        .optional()?
        .flatten())
}

fn noter_modseq(db: &Database, boite: &Mailbox, modseq: i64) -> Result<(), Error> {
    db.writer()?.execute(
        &format!("UPDATE folders SET modseq=max(coalesce(modseq,0),?4) WHERE {GENERATION}"),
        params![boite.account, boite.folder, boite.validity, modseq],
    )?;
    Ok(())
}

// Exécute `f` hors de la boucle asynchrone, avec la base et le dossier.
async fn bloquant<T: Send + 'static>(
    db: &Arc<Database>,
    boite: &Mailbox,
    f: impl FnOnce(&Database, &Mailbox) -> Result<T, Error> + Send + 'static,
) -> Result<T, Error> {
    let base = db.clone();
    let portee = boite.clone();
    spawn_blocking(move || f(&base, &portee)).await?
}

// Indicateurs relevés par une commande FETCH ; `plus_haut` garde le plus haut MODSEQ vu.
async fn relire(
    session: &mut ImapSession,
    commande: &str,
    plus_haut: &mut i64,
) -> Result<BTreeMap<u32, Vec<String>>, Error> {
    let mut drapeaux = BTreeMap::new();
    command(session, commande, |rep| {
        if let Some((uid, flags, modseq)) = relever(rep)? {
            *plus_haut = (*plus_haut).max(modseq.unwrap_or_default().try_into()?);
            drapeaux.insert(uid, flags);
        }
        Ok(())
    })
    .await?;
    Ok(drapeaux)
}

// Indicateurs changés depuis un MODSEQ, et lettres encore présentes dans le dossier.
type Changements = (BTreeMap<u32, Vec<String>>, BTreeSet<u32>);

async fn changements(
    session: &mut ImapSession,
    depuis: i64,
    plus_haut: &mut i64,
) -> Result<Changements, Error> {
    let commande = format!("UID FETCH 1:* (UID FLAGS) (CHANGEDSINCE {depuis})");
    let changees = relire(session, &commande, plus_haut).await?;
    let mut presentes = BTreeSet::new();
    command(session, "UID SEARCH ALL", |rep| {
        if let Response::MailboxData(MailboxDatum::Search(ids)) = rep {
            presentes.extend(ids.iter().copied());
        }
        Ok(())
    })
    .await?;
    Ok((changees, presentes))
}

// Une lettre présente et inchangée garde ses indicateurs.
fn retenir(
    anciens: &[(u32, String)],
    (changees, presentes): &Changements,
) -> Result<BTreeMap<u32, Vec<String>>, Error> {
    anciens
        .iter()
        .filter(|(uid, _)| presentes.contains(uid))
        .map(|(uid, ancienne)| {
            let flags = match changees.get(uid) {
                Some(flags) => flags.clone(),
                None => durables(serde_json::from_str(ancienne)?),
            };
            Ok((*uid, flags))
        })
        .collect()
}

fn lot(anciens: &[(u32, String)], condstore: bool) -> String {
    let ids = anciens
        .iter()
        .map(|(uid, _)| uid.to_string())
        .collect::<Vec<_>>()
        .join(",");
    let objets = if condstore {
        "(UID FLAGS MODSEQ)"
    } else {
        "(UID FLAGS)"
    };
    format!("UID FETCH {ids} {objets}")
}

/// Rapproche les lettres connues du dossier sélectionné : indicateurs changés et
/// lettres supprimées ailleurs. Avec CONDSTORE, seuls les changements depuis le dernier
/// rapprochement sont relus ; sinon, toutes les lettres connues, par lots.
pub(in crate::sync) async fn verifier(
    db: &Arc<Database>,
    session: &mut ImapSession,
    boite: &Mailbox,
) -> Result<(), Error> {
    let depuis = if boite.condstore {
        bloquant(db, boite, modseq_connu).await?
    } else {
        None
    };
    let mut plus_haut = depuis.unwrap_or_default();
    let changes = match depuis {
        Some(depuis) => Some(changements(session, depuis, &mut plus_haut).await?),
        None => None,
    };
    let mut apres = 0;
    loop {
        let anciens = bloquant(db, boite, move |db, b| {
            Ok(connus(&*db.reader()?, b, apres)?)
        })
        .await?;
        let Some((fin, _)) = anciens.last() else {
            break;
        };
        apres = *fin;
        let drapeaux = match &changes {
            Some(changes) => retenir(&anciens, changes)?,
            None => relire(session, &lot(&anciens, boite.condstore), &mut plus_haut).await?,
        };
        bloquant(db, boite, move |db, b| {
            appliquer(&mut *db.writer()?, b, anciens, &drapeaux)
        })
        .await?;
    }
    if boite.condstore && plus_haut > 0 {
        bloquant(db, boite, move |db, b| noter_modseq(db, b, plus_haut)).await?;
    }
    Ok(())
}

#[cfg(test)]
mod lecture_des_drapeaux;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        admin::{for_domain, login_mailbox},
        sync::messages::mailboxes,
        test_support::{BOITES_DE_TEST, TestApp, tls_acceptor},
    };
    use tokio::{
        io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
        net::TcpListener,
    };

    // Messagerie simulée : chaque commande attendue reçoit ses réponses, puis OK.
    async fn messagerie(
        dialogue: Vec<(&'static str, &'static str)>,
    ) -> (u16, tokio::task::JoinHandle<()>) {
        let ecoute = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = ecoute.local_addr().unwrap().port();
        let tache = tokio::spawn(async move {
            let (socket, _) = ecoute.accept().await.unwrap();
            let mut io = BufReader::new(tls_acceptor().accept(socket).await.unwrap());
            io.write_all(b"* OK banc\r\n").await.unwrap();
            for (attendue, reponses) in dialogue {
                let mut ligne = String::new();
                io.read_line(&mut ligne).await.unwrap();
                let (etiquette, recue) = ligne.trim_end().split_once(' ').unwrap();
                assert_eq!(recue, attendue);
                io.write_all(format!("{reponses}{etiquette} OK fait\r\n").as_bytes())
                    .await
                    .unwrap();
            }
        });
        (port, tache)
    }

    fn etat(app: &TestApp) -> Result<(String, Option<i64>), Error> {
        let db = app.db.reader()?;
        let lettres = db.query_row(
            "SELECT group_concat(uid||':'||flags,' ' ORDER BY uid) FROM messages WHERE folder_id=1",
            [],
            |r| r.get(0),
        )?;
        let modseq = db.query_row("SELECT modseq FROM folders WHERE id=1", [], |r| r.get(0))?;
        Ok((lettres, modseq))
    }

    #[tokio::test]
    async fn condstore_ne_relit_que_les_changements_et_retire_les_lettres_disparues()
    -> Result<(), Error> {
        let (port, messagerie) = messagerie(vec![
            (r#"LOGIN "alice@recette.test" "secret""#, ""),
            (
                "UID FETCH 1,2,3 (UID FLAGS MODSEQ)",
                "* 1 FETCH (UID 1 FLAGS (\\Seen) MODSEQ (1))\r\n* 2 FETCH (UID 2 FLAGS () MODSEQ (1))\r\n",
            ),
            (
                "UID FETCH 1:* (UID FLAGS) (CHANGEDSINCE 1)",
                "* 2 FETCH (UID 2 FLAGS (\\Flagged) MODSEQ (9))\r\n",
            ),
            ("UID SEARCH ALL", "* SEARCH 2\r\n"),
            // Une fois CONDSTORE activé, la messagerie joint MODSEQ à toute réponse FETCH.
            (
                "UID FETCH 2 (UID FLAGS)",
                "* 1 FETCH (UID 2 FLAGS (\\Flagged) MODSEQ (12))\r\n",
            ),
        ])
        .await;
        let app = TestApp::new()?;
        {
            let db = app.db.writer()?;
            db.execute_batch(BOITES_DE_TEST)?;
            db.execute(
                "UPDATE server_profiles SET imap_port=?1,domains='[\"recette.test\"]'",
                [port],
            )?;
            for uid in 1..=3 {
                db.execute(
                    "INSERT INTO messages(account_id,folder_id,uidvalidity,uid,thread_id,recipients,
                        subject,received_at,flags,size,has_attachments,snippet)
                     VALUES(1,1,1,?1,?1,'{}','Courrier',0,'[]',0,0,'')",
                    [uid],
                )?;
            }
        }
        let profil = for_domain(&*app.db.reader()?, "recette.test")?
            .unwrap()
            .profile;
        let mut session = login_mailbox(&profil, "alice@recette.test", "secret")
            .await
            .map_err(|_| "Connexion refusée.")?;
        let mut boite = mailboxes(&*app.db.reader()?, 1)?.remove(0);
        boite.condstore = true;
        // Sans MODSEQ connu, toutes les lettres sont relues, avec leur MODSEQ.
        verifier(&app.db, &mut session, &boite).await?;
        assert_eq!(etat(&app)?, (r#"1:["\\Seen"] 2:[]"#.into(), Some(1)));
        // Ensuite, seuls les changements arrivent ; la recherche révèle la suppression.
        verifier(&app.db, &mut session, &boite).await?;
        assert_eq!(etat(&app)?, (r#"2:["\\Flagged"]"#.into(), Some(9)));
        // Sans CONDSTORE, les lettres connues sont relues par lots, comme avant, et le
        // MODSEQ joint n’est pas retenu.
        boite.condstore = false;
        verifier(&app.db, &mut session, &boite).await?;
        assert_eq!(etat(&app)?, (r#"2:["\\Flagged"]"#.into(), Some(9)));
        // Un dossier sans lettre connue n’envoie rien et ne retient aucun MODSEQ.
        let mut atelier = mailboxes(&*app.db.reader()?, 1)?.remove(1);
        atelier.condstore = true;
        verifier(&app.db, &mut session, &atelier).await?;
        let modseq: Option<i64> =
            app.db
                .reader()?
                .query_row("SELECT modseq FROM folders WHERE id=2", [], |r| r.get(0))?;
        assert_eq!((atelier.path.as_str(), modseq), ("Atelier", None));
        messagerie.await?;
        Ok(())
    }
}
