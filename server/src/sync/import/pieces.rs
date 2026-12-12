//! Rattrapage des pièces des lettres importées avant qu’elles soient lues avec leur
//! en-tête : leurs noms, puis l’index de la galerie. La structure MIME est relue par lots,
//! au rang de l’indexation, dans le dossier déjà examiné. Une lettre sans pièce n’a rien
//! à rattraper.

use async_imap::imap_proto::{AttributeValue, Response};
use rusqlite::{Connection, params};
use tokio::task::spawn_blocking;

use super::super::{
    Context, Priorite,
    imap::command,
    messages::{Mailbox, ranger_pieces},
    preview::{Piece, Structure},
};
use crate::{Error, admin::ImapSession};

const LOT: usize = 100;

pub(super) async fn rattraper(
    context: &Context,
    session: &mut ImapSession,
    boite: &Mailbox,
) -> Result<(), Error> {
    let mut apres = 0;
    loop {
        let (db, cible) = (context.db.clone(), boite.clone());
        let uids = spawn_blocking(move || inconnus(&*db.reader()?, &cible, apres)).await??;
        let Some(&dernier) = uids.last() else {
            return Ok(());
        };
        // Une lecture ou un préchargement demandé entre-temps passe avant ce lot.
        context
            .priorites
            .tour(boite.account, Priorite::Indexation)
            .await;
        let lues = structures(session, &uids).await?;
        let (db, cible) = (context.db.clone(), boite.clone());
        spawn_blocking(move || enregistrer(&mut *db.writer()?, &cible, &lues)).await??;
        apres = dernier;
    }
}

// Lettres du dossier, dans la génération synchronisée, dont les noms ou l’index des
// pièces manquent.
fn inconnus(db: &Connection, boite: &Mailbox, apres: u32) -> Result<Vec<u32>, Error> {
    let uids = db
        .prepare_cached(
            "SELECT uid FROM messages m WHERE (account_id,folder_id,uidvalidity)=(?1,?2,?3)
             AND uid>?4 AND has_attachments AND (attachment_names IS NULL OR NOT EXISTS(
                 SELECT 1 FROM message_attachments a WHERE (a.account_id,a.folder_id,a.uidvalidity,a.uid)
                     =(m.account_id,m.folder_id,m.uidvalidity,m.uid)))
             ORDER BY uid LIMIT ?5",
        )?
        .query_map(
            params![
                boite.account,
                boite.folder,
                boite.validity,
                apres,
                LOT as i64
            ],
            |r| r.get(0),
        )?
        .collect::<rusqlite::Result<_>>()?;
    Ok(uids)
}

/// Noms joints et pièces de chaque lettre relue.
type Lue = (u32, String, Vec<Piece>);

async fn structures(session: &mut ImapSession, uids: &[u32]) -> Result<Vec<Lue>, Error> {
    let ensemble = uids
        .iter()
        .map(u32::to_string)
        .collect::<Vec<_>>()
        .join(",");
    let mut noms = Vec::with_capacity(uids.len());
    command(
        session,
        &format!("UID FETCH {ensemble} (UID BODYSTRUCTURE)"),
        |reponse| {
            if let Response::Fetch(_, attributs) = reponse
                && let Some(uid) = attributs.iter().find_map(|a| match a {
                    AttributeValue::Uid(uid) => Some(*uid),
                    _ => None,
                })
                && uids.contains(&uid)
                && let Some(structure) = attributs.iter().find_map(|a| match a {
                    AttributeValue::BodyStructure(partie) => Some(Structure::read(partie)),
                    _ => None,
                })
            {
                noms.push((uid, structure.noms.join("\n"), structure.pieces));
            }
            Ok(())
        },
    )
    .await?;
    Ok(noms)
}

fn enregistrer(db: &mut Connection, boite: &Mailbox, lues: &[Lue]) -> Result<(), Error> {
    let tx = db.transaction()?;
    {
        let mut ecrire = tx.prepare_cached(
            "UPDATE messages SET attachment_names=?5
             WHERE (account_id,folder_id,uidvalidity,uid)=(?1,?2,?3,?4) AND attachment_names IS NULL",
        )?;
        for (uid, liste, pieces) in lues {
            ecrire.execute(params![
                boite.account,
                boite.folder,
                boite.validity,
                uid,
                liste
            ])?;
            ranger_pieces(
                &tx,
                (boite.account, boite.folder, boite.validity, *uid),
                pieces,
            )?;
        }
    }
    tx.commit()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::{sync::Arc, time::Duration};

    use tokio::{
        io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
        net::TcpListener,
        sync::mpsc,
        time::timeout,
    };

    use super::{super::super::messages, Context, rattraper};
    use crate::{
        Error,
        admin::{for_domain, login_mailbox},
        test_support::{BOITES_DE_TEST, TestApp, tls_acceptor},
    };

    const PIECES: &str = r#"(("text" "plain" NIL NIL NIL "7bit" 4 1)("application" "pdf" NIL NIL NIL "base64" 20 NIL ("attachment" ("filename" "=?UTF-8?Q?devis_sign=C3=A9.pdf?=")))("image" "png" ("name" "plan.png") NIL NIL "base64" 20) "MIXED")"#;
    const SANS_NOM: &str = r#"(("text" "plain" NIL NIL NIL "7bit" 4 1)("application" "pdf" NIL NIL NIL "base64" 20) "MIXED")"#;

    // Messagerie qui livre la structure des lettres 1, 4 et 6, et d’une lettre non demandée.
    async fn messagerie() -> (u16, mpsc::UnboundedReceiver<String>) {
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
                let donnees = if commande.starts_with("UID FETCH") {
                    format!(
                        "* 1 FETCH (UID 1 BODYSTRUCTURE {PIECES})\r\n* 2 FETCH (UID 9 BODYSTRUCTURE {PIECES})\r\n* 3 FETCH (UID 4 BODYSTRUCTURE {SANS_NOM})\r\n* 4 FETCH (UID 6 BODYSTRUCTURE {PIECES})\r\n"
                    )
                } else {
                    String::new()
                };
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
    async fn relit_la_structure_des_seules_lettres_a_pieces_sans_noms_ou_sans_index()
    -> Result<(), Error> {
        let (port, mut commandes) = messagerie().await;
        let app = TestApp::new()?;
        app.db.writer()?.execute_batch(&format!(
            "{BOITES_DE_TEST}
             UPDATE server_profiles SET imap_port={port},domains='[\"recette.test\"]';
             INSERT INTO messages(account_id,folder_id,uidvalidity,uid,recipients,subject,received_at,
                flags,size,has_attachments,snippet,thread_id,attachment_names)
             VALUES (1,1,1,1,'{{}}','Devis',0,'[]',0,1,'','f1',NULL),
                    (1,1,1,4,'{{}}','Pièce sans nom',0,'[]',0,1,'','f4',NULL),
                    (1,1,1,5,'{{}}','Sans pièce',0,'[]',0,0,'','f5',NULL),
                    (1,1,1,6,'{{}}','Déjà lue',0,'[]',0,1,'','f6','connu.pdf'),
                    (1,1,1,9,'{{}}','Hors demande',0,'[]',0,0,'','f9',NULL),
                    (1,2,1,2,'{{}}','Autre dossier',0,'[]',0,1,'','f2',NULL);"
        ))?;
        let profil = for_domain(&*app.db.reader()?, "recette.test")?
            .unwrap()
            .profile;
        let mut session = login_mailbox(&profil, "alice@recette.test", "secret")
            .await
            .map_err(|_| "Connexion refusée.")?;
        let boite = messages::mailboxes(&*app.db.reader()?, 1)?.remove(0);
        let context = Arc::new(Context {
            db: app.db.clone(),
            key: None,
            allow_test: true,
            priorites: Default::default(),
            etat: Default::default(),
        });
        timeout(
            Duration::from_secs(5),
            rattraper(&context, &mut session, &boite),
        )
        .await??;
        assert_eq!(
            commandes.try_recv().ok().as_deref(),
            Some("UID FETCH 1,4,6 (UID BODYSTRUCTURE)")
        );
        assert!(commandes.try_recv().is_err());
        let noms = app
            .db
            .reader()?
            .prepare(
                "SELECT folder_id||'-'||uid, attachment_names FROM messages ORDER BY folder_id,uid",
            )?
            .query_map([], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let attendus = [
            ("1-1", Some("devis signé.pdf\nplan.png")),
            ("1-4", Some("")),
            ("1-5", None),
            ("1-6", Some("connu.pdf")),
            ("1-9", None),
            ("2-2", None),
        ];
        assert_eq!(
            noms.iter()
                .map(|(cle, nom)| (cle.as_str(), nom.as_deref()))
                .collect::<Vec<_>>(),
            attendus
        );
        let trouvees: Vec<String> = app
            .db
            .reader()?
            .prepare(
                "SELECT subject FROM message_search WHERE message_search MATCH 'attachments:signe'",
            )?
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        assert_eq!(trouvees, ["Devis"]);
        // L’index de la galerie reçoit les pièces des lettres relues, noms déjà connus compris.
        let pieces: Vec<(u32, String, Option<String>, String, i64)> = app
            .db
            .reader()?
            .prepare("SELECT uid,part,name,family,size FROM message_attachments ORDER BY uid,part")?
            .query_map([], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
            })?
            .collect::<rusqlite::Result<_>>()?;
        let devis = Some("devis signé.pdf".to_owned());
        let plan = Some("plan.png".to_owned());
        assert_eq!(
            pieces,
            [
                (1, "2".into(), devis.clone(), "pdf".into(), 12),
                (1, "3".into(), plan.clone(), "image".into(), 12),
                (4, "2".into(), None, "pdf".into(), 12),
                (6, "2".into(), devis, "pdf".into(), 12),
                (6, "3".into(), plan, "image".into(), 12),
            ]
        );
        Ok(())
    }
}
