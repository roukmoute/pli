mod auteurs;
mod pieces;
mod surveillance;
use std::{num::NonZeroU32, sync::Arc, time::Duration};

use async_imap::imap_proto::{MailboxDatum, Response};
use tokio::{task::spawn_blocking, time::timeout};

use super::{
    Context, Priorite, discovery, header,
    imap::{COMMAND_TIMEOUT, Regeneration, command},
    messages::{self, Mailbox},
    reconstruction,
};
use crate::{Error, admin::ImapSession, db::Database};

const BATCH_SIZE: usize = 50;

async fn examine(
    session: &mut ImapSession,
    mailbox: &Mailbox,
) -> Result<Option<NonZeroU32>, Error> {
    let selected = timeout(COMMAND_TIMEOUT, session.examine(&mailbox.path)).await??;
    if selected.uid_validity != Some(mailbox.validity) {
        return Err(Regeneration.into());
    }
    Ok(selected.uid_next.and_then(NonZeroU32::new))
}

async fn fetch(
    session: &mut ImapSession,
    ids: &[u32],
    local_test: bool,
    relais: &super::anonaddy::Relais,
    repondeur: bool,
) -> Result<Vec<header::Header>, Error> {
    let set = ids.iter().map(u32::to_string).collect::<Vec<_>>().join(",");
    let query = format!("UID FETCH {set} {}", relais.champs(repondeur));
    let mut messages = Vec::with_capacity(ids.len());
    command(session, &query, |response| {
        if let Response::Fetch(_, attrs) = response
            && let Some(header) = header::parse(attrs, relais)?
            && ids.contains(&header.uid)
        {
            messages.push(header);
        }
        Ok(())
    })
    .await?;
    super::preview::load(session, &mut messages, local_test).await?;
    messages.sort_unstable_by_key(|m| std::cmp::Reverse(m.uid));
    if repondeur {
        messages.reverse();
    }
    Ok(messages)
}

// IMAP interprète une plage inversée dans les deux sens et inclut ses deux bornes.
fn uid_search(start: u32, end: u32) -> Option<String> {
    (start < end).then(|| format!("UID SEARCH UID {start}:{}", end - 1))
}

fn plan_history(
    db: &Database,
    mailbox: &Mailbox,
    end: u32,
    mut remote: Vec<u32>,
) -> Result<Vec<u32>, Error> {
    remote.sort_unstable();
    remote.dedup();
    let mut writer = db.writer()?;
    let tx = writer.transaction()?;
    let pending = messages::missing(&tx, mailbox, &remote)?;
    let indexed = remote.len() - pending.len();
    let changed = tx.execute(
        "INSERT INTO folder_imports(folder_id,uidvalidity,until_uid,expected,indexed)
         SELECT id,?2,?3,?4,?5 FROM folders
         WHERE id=?1 AND coalesce(rebuild_uidvalidity,uidvalidity)=?2
         ON CONFLICT(folder_id) DO UPDATE SET uidvalidity=excluded.uidvalidity,
         until_uid=excluded.until_uid,expected=excluded.expected,indexed=excluded.indexed",
        rusqlite::params![
            mailbox.folder,
            mailbox.validity,
            end,
            remote.len() as i64,
            indexed as i64
        ],
    )?;
    if changed == 0 {
        return Err(Regeneration.into());
    }
    tx.commit()?;
    Ok(pending)
}

// Seuls les lots de nouvelles arrivées demandent les en-têtes du répondeur.
fn lots_a_lire(uids: &[u32], nombre: usize) -> impl Iterator<Item = (&[u32], bool)> {
    let (arrivees, autres) = uids.split_at(nombre);
    arrivees
        .chunks(BATCH_SIZE)
        .map(|ids| (ids, true))
        .chain(autres.chunks(BATCH_SIZE).map(|ids| (ids, false)))
}

async fn import_range(
    context: &Arc<Context>,
    session: &mut ImapSession,
    mailbox: &Mailbox,
    start: u32,
    end: u32,
    historique: bool,
) -> Result<(), Error> {
    let Some(query) = uid_search(start, end) else {
        return Ok(());
    };
    // SEARCH n'énumère que les UID existants, même dans un dossier très clairsemé.
    let mut remote = Vec::new();
    command(session, &query, |response| {
        if let Response::MailboxData(MailboxDatum::Search(found)) = response {
            remote.extend(found.iter().copied().filter(|id| (start..end).contains(id)));
        }
        Ok(())
    })
    .await?;
    let db = &context.db;
    let reader = db.clone();
    let scope = mailbox.clone();
    let (pending, nombre) = spawn_blocking(move || -> Result<_, Error> {
        let mut pending = if historique {
            plan_history(&reader, &scope, end, remote)
        } else {
            messages::missing(&*reader.reader()?, &scope, &remote)
        }?;
        let nombre = messages::ordonner_arrivees(&reader, &scope, &mut pending)?;
        Ok((pending, nombre))
    })
    .await??;
    for (ids, repondeur) in lots_a_lire(&pending, nombre) {
        // Une lecture ou un préchargement demandé entre-temps passe avant ce lot.
        context
            .priorites
            .tour(mailbox.account, Priorite::Indexation)
            .await;
        let headers = fetch(session, ids, mailbox.local_test, &context.relais, repondeur).await?;
        let writer = db.clone();
        let scope = mailbox.clone();
        let reponses =
            spawn_blocking(move || messages::save_batch(&mut *writer.writer()?, &scope, &headers))
                .await??;
        if reponses {
            super::Lecteur::pour(context).appliquer(mailbox.account);
        }
    }
    if historique {
        // Tous les FETCH ont abouti. Un UID expurgé après SEARCH sort du total.
        let db = db.clone();
        let scope = mailbox.clone();
        spawn_blocking(move || -> Result<_, Error> {
            db.writer()?.execute(
                "UPDATE folder_imports SET expected=indexed WHERE folder_id=?1 AND uidvalidity=?2 AND until_uid=?3",
                rusqlite::params![scope.folder,scope.validity,end],
            )?;
            Ok(())
        }).await??;
    }
    Ok(())
}

async fn history(
    context: &Arc<Context>,
    mut session: ImapSession,
    mailboxes: &[Mailbox],
) -> Result<(), Error> {
    let db = &context.db;
    for mailbox in mailboxes.iter().filter(|m| m.next > 1 || m.reconstruction) {
        examine(&mut session, mailbox).await?;
        // À la reconnexion, les lettres déjà connues retrouvent leurs indicateurs et
        // celles supprimées depuis un autre appareil quittent la projection.
        surveillance::verifier(db, &mut session, mailbox).await?;
        auteurs::rattraper(context, &mut session, mailbox).await?;
        import_range(context, &mut session, mailbox, 1, mailbox.next, true).await?;
        pieces::rattraper(context, &mut session, mailbox).await?;
        context.etat.verifie(mailbox.account, mailbox.folder);
        if mailbox.reconstruction {
            // La nouvelle génération est complète : les vues basculent d’un coup.
            let db = db.clone();
            let (compte, dossier) = (mailbox.account, mailbox.folder);
            spawn_blocking(move || reconstruction::basculer(&mut *db.writer()?, compte, dossier))
                .await??;
        }
    }
    let _ = timeout(Duration::from_secs(1), session.logout()).await;
    Ok(())
}

pub(super) async fn actualiser(
    context: &Arc<Context>,
    session: &mut ImapSession,
    boite: &Mailbox,
    debut: u32,
) -> Result<u32, Error> {
    let fin = match examine(session, boite).await? {
        Some(fin) => fin,
        None => discovery::status(session, &boite.path).await?.next,
    }
    .get();
    import_range(context, session, boite, debut, fin, false).await?;
    Ok(fin)
}

pub(super) async fn run(
    context: &Arc<Context>,
    session: ImapSession,
    mailboxes: &[Mailbox],
    idle: bool,
) -> Result<(), Error> {
    let inbox = mailboxes
        .iter()
        .position(|m| m.inbox)
        .ok_or("INBOX absente.")?;
    // Le sondage dispose de sa connexion, même si FETCH attend encore un littéral d'historique.
    let (termine, fin_import) = tokio::sync::watch::channel(false);
    let importer = async {
        history(context, session, mailboxes).await?;
        termine.send_replace(true);
        Ok::<(), Error>(())
    };
    tokio::try_join!(
        importer,
        surveillance::suivre(context, mailboxes, inbox, idle, fin_import)
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{Context, Priorite, import_range, messages, plan_history, uid_search};
    use crate::{
        Error,
        admin::{for_domain, login_mailbox},
        test_support::{BOITES_DE_TEST, TestApp, tls_acceptor},
    };
    use std::{sync::Arc, time::Duration};
    use tokio::{
        io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
        net::TcpListener,
        sync::mpsc,
        time::timeout,
    };

    // Messagerie qui accepte toute commande et transmet celles qui portent sur des UID.
    pub(super) async fn messagerie(
        repondre: impl Fn(&str) -> String + Send + 'static,
    ) -> (u16, mpsc::UnboundedReceiver<String>) {
        let ecoute = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = ecoute.local_addr().unwrap().port();
        let (commandes, recues) = mpsc::unbounded_channel();
        tokio::spawn(async move {
            let (socket, _) = ecoute.accept().await.unwrap();
            let mut io = BufReader::new(tls_acceptor().accept(socket).await.unwrap());
            io.write_all(b"* OK banc\r\n").await.unwrap();
            let mut ligne = String::new();
            while io.read_line(&mut ligne).await.unwrap() > 0 {
                let (etiquette, commande) = ligne.trim_end().split_once(' ').unwrap();
                let donnees = repondre(commande);
                if commande.starts_with("UID ") {
                    let _ = commandes.send(commande.to_owned());
                }
                io.write_all(format!("{donnees}{etiquette} OK fait\r\n").as_bytes())
                    .await
                    .unwrap();
                ligne.clear();
            }
        });
        (port, recues)
    }

    #[tokio::test]
    async fn un_lot_d_indexation_attend_la_fin_des_lectures_demandees() -> Result<(), Error> {
        let (port, mut commandes) = messagerie(|commande| {
            if commande.starts_with("UID SEARCH") {
                "* SEARCH 1 2\r\n".into()
            } else {
                String::new()
            }
        })
        .await;
        let app = TestApp::new()?;
        app.db.writer()?.execute_batch(BOITES_DE_TEST)?;
        app.db.writer()?.execute(
            "UPDATE server_profiles SET imap_port=?1,domains='[\"recette.test\"]'",
            [port],
        )?;
        let profil = for_domain(&*app.db.reader()?, "recette.test")?
            .unwrap()
            .profile;
        let mut session = login_mailbox(&profil, "alice@recette.test", "secret")
            .await
            .map_err(|_| "Connexion refusée.")?;
        let boite = messages::mailboxes(&*app.db.reader()?, 1)?.remove(0);
        let context = Arc::new(Context::banc(app.db.clone()));
        let lecture = context.priorites.tour(1, Priorite::Lecture).await;
        let import = tokio::spawn({
            let context = context.clone();
            async move {
                import_range(&context, &mut session, &boite, 1, 3, false)
                    .await
                    .map_err(|erreur| erreur.to_string())
            }
        });
        let attendre = Duration::from_secs(2);
        assert_eq!(
            timeout(attendre, commandes.recv()).await?.as_deref(),
            Some("UID SEARCH UID 1:2")
        );
        // Le lot ne part pas tant que la lecture garde sa place.
        assert!(
            timeout(Duration::from_millis(200), commandes.recv())
                .await
                .is_err()
        );
        drop(lecture);
        let lot = timeout(attendre, commandes.recv())
            .await?
            .unwrap_or_default();
        assert!(lot.starts_with("UID FETCH 2,1 "), "{lot}");
        timeout(attendre, import).await???;
        Ok(())
    }

    #[test]
    fn le_repondeur_ne_change_pas_les_entetes_d_historique() {
        let ids = [4, 5, 6, 3, 2];
        let lots = super::lots_a_lire(&ids, 3).collect::<Vec<_>>();
        assert_eq!(lots, [(&ids[..3], true), (&ids[3..], false)]);
        assert_eq!(
            super::lots_a_lire(&ids, 0).collect::<Vec<_>>(),
            [(&ids[..], false)]
        );
        assert_eq!(
            super::lots_a_lire(&ids, ids.len()).collect::<Vec<_>>(),
            [(&ids[..], true)]
        );
    }

    #[test]
    fn historique_clairseme_compte_les_uid_uniques_et_refuse_une_generation_perimee()
    -> Result<(), Error> {
        let app = TestApp::new()?;
        let inbox = {
            let db = app.db.writer()?;
            db.execute_batch(BOITES_DE_TEST)?;
            db.execute_batch(
                "INSERT INTO messages(account_id,folder_id,uidvalidity,uid,thread_id,
                recipients,subject,received_at,flags,size,has_attachments,snippet)
                VALUES(1,1,1,4,'ancien','{}','Ancienne lettre',0,'[]',0,0,'')",
            )?;
            messages::mailboxes(&db, 1)?.remove(0)
        };
        assert_eq!(
            plan_history(&app.db, &inbox, 200, vec![20, 4, 4, 150, 20])?,
            [150, 20]
        );
        let etat = || -> Result<(i64, i64, i64), Error> {
            Ok(app.db.reader()?.query_row(
                "SELECT until_uid,expected,indexed FROM folder_imports WHERE folder_id=1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )?)
        };
        assert_eq!(etat()?, (200, 3, 1));
        assert!(plan_history(&app.db, &inbox, 201, vec![4])?.is_empty());
        assert_eq!(etat()?, (201, 1, 1));
        app.db
            .writer()?
            .execute("UPDATE folders SET uidvalidity=2 WHERE id=1", [])?;
        assert!(plan_history(&app.db, &inbox, 200, vec![20, 4]).is_err());
        assert!(etat().is_err());
        Ok(())
    }

    #[test]
    fn only_requests_a_nonempty_inclusive_imap_range() {
        assert_eq!(uid_search(52, 52), None);
        assert_eq!(uid_search(53, 52), None);
        assert_eq!(uid_search(52, 53).as_deref(), Some("UID SEARCH UID 52:52"));
    }
}
