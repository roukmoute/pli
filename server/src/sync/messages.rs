use rusqlite::{Connection, Transaction, params};
use serde::Serialize;

use super::{familles, header::Header, preview::Piece};
use crate::Error;

#[derive(Clone)]
pub(super) struct Mailbox {
    pub account: i64,
    pub folder: i64,
    pub path: String,
    pub validity: u32,
    pub next: u32,
    pub inbox: bool,
    pub local_test: bool,
    pub(super) screen_from: Option<u32>,
    /// Dossier Brouillons : ses lettres ne rejoignent aucune conversation.
    drafts: bool,
    /// La génération synchronisée remplacera celle que montrent les vues.
    pub reconstruction: bool,
    /// La messagerie annonce CONDSTORE : seuls les indicateurs changés sont relus.
    pub condstore: bool,
}

/// Dossiers ouvrables du compte, une reconstruction en tête. Chacun porte la génération
/// à synchroniser : celle qui se reconstruit, sinon celle que montrent les vues.
pub(super) fn mailboxes(db: &Connection, account: i64) -> rusqlite::Result<Vec<Mailbox>> {
    db.prepare(
        "SELECT f.id, f.remote_path, coalesce(f.rebuild_uidvalidity,f.uidvalidity),
                coalesce(f.rebuild_uidnext,f.uidnext), f.role IS 'inbox',
                CASE WHEN f.role='inbox' AND coalesce(f.rebuild_uidvalidity,f.uidvalidity)=b.uidvalidity
                     THEN b.uidnext END, p.local_test,
                f.role IS 'drafts', f.rebuild_uidvalidity IS NOT NULL
         FROM folders f JOIN inbox_markers b ON b.account_id=f.account_id
         JOIN accounts a ON a.id=f.account_id JOIN server_profiles p ON p.id=a.server_profile_id
         WHERE f.account_id=?1 AND f.uidnext IS NOT NULL
         ORDER BY f.rebuild_uidvalidity IS NOT NULL DESC, f.role IS 'inbox' DESC, f.id",
    )?
    .query_map([account], |r| {
        Ok(Mailbox {
            account,
            folder: r.get(0)?,
            path: r.get(1)?,
            validity: r.get(2)?,
            next: r.get(3)?,
            inbox: r.get(4)?,
            screen_from: r.get(5)?,
            local_test: r.get(6)?,
            drafts: r.get(7)?,
            reconstruction: r.get(8)?,
            condstore: false,
        })
    })?
    .collect()
}

pub(super) fn missing(
    db: &Connection,
    mailbox: &Mailbox,
    remote: &[u32],
) -> Result<Vec<u32>, Error> {
    let mut query = db.prepare_cached(
        "SELECT DISTINCT value FROM json_each(?4) WHERE NOT EXISTS (
            SELECT 1 FROM messages WHERE account_id=?1 AND folder_id=?2 AND uidvalidity=?3 AND uid=value
         ) ORDER BY value DESC",
    )?;
    let rows = query.query_map(
        params![
            mailbox.account,
            mailbox.folder,
            mailbox.validity,
            serde_json::to_string(remote)?
        ],
        |r| r.get(0),
    )?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

// L’historique s’indexe du plus récent au plus ancien. Quand le répondeur est actif,
// traiter d’abord les nouvelles arrivées dans l’ordre IMAP, même sur plusieurs lots.
pub(super) fn ordonner_arrivees(
    db: &crate::db::Database,
    boite: &Mailbox,
    uids: &mut [u32],
) -> Result<usize, Error> {
    let Some(debut) = boite.screen_from else {
        return Ok(0);
    };
    let nombre = uids.partition_point(|uid| *uid >= debut);
    if nombre == 0
        || boite.reconstruction
        || !crate::absence::envoi::actif(&*db.reader()?, boite.account)?
    {
        return Ok(0);
    }
    uids[..nombre].reverse();
    Ok(nombre)
}

fn thread(tx: &Transaction<'_>, mailbox: &Mailbox, message: &Header) -> Result<String, Error> {
    let account = mailbox.account;
    // La copie d’un brouillon change à chaque enregistrement : elle reste hors des fils.
    let liens = if mailbox.drafts {
        None
    } else {
        Some(message.references.iter().chain(&message.message_id))
    };
    let ids: Vec<_> = liens.into_iter().flatten().collect();
    let Some(first) = ids.first() else {
        return Ok(format!(
            "{account}/uid/{}/{}/{}",
            mailbox.folder, mailbox.validity, message.uid
        ));
    };
    let links = serde_json::to_string(&ids)?;
    let threads: Vec<String> = tx
        .prepare_cached(
            "SELECT DISTINCT thread_id FROM thread_references WHERE account_id=?1
           AND message_id IN (SELECT value FROM json_each(?2)) ORDER BY thread_id",
        )?
        .query_map(params![account, links], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    let mut threads = threads.into_iter();
    let thread = threads
        .next()
        .unwrap_or_else(|| format!("{account}/id/{first}"));
    // Une réponse découverte tard peut relier deux groupes déjà importés.
    for previous in threads {
        for sql in [
            "UPDATE messages SET thread_id=?3 WHERE account_id=?1 AND thread_id=?2",
            "UPDATE thread_references SET thread_id=?3 WHERE account_id=?1 AND thread_id=?2",
        ] {
            tx.prepare_cached(sql)?
                .execute(params![account, previous, thread])?;
        }
    }
    tx.prepare_cached(
        "INSERT INTO thread_references SELECT ?1, value, ?3 FROM json_each(?2) WHERE true
         ON CONFLICT(account_id, message_id) DO NOTHING",
    )?
    .execute(params![account, links, thread])?;
    Ok(thread)
}

// L’import et la reprise d’une adresse de relais ont la même frontière de tri.
pub(super) fn proposer(
    tx: &Transaction<'_>,
    mailbox: &Mailbox,
    uid: u32,
    address: &str,
) -> rusqlite::Result<()> {
    if mailbox.screen_from.is_some_and(|start| uid >= start) {
        tx.prepare_cached(
            "INSERT INTO sender_decisions(account_id,address) VALUES (?1,?2)
             ON CONFLICT(account_id,address) DO NOTHING",
        )?
        .execute(params![mailbox.account, address])?;
    }
    Ok(())
}

fn insert(tx: &Transaction<'_>, mailbox: &Mailbox, m: &Header) -> Result<bool, Error> {
    let address = m.sender.as_ref().map(|s| &s.address);
    if let Some(address) = address {
        proposer(tx, mailbox, m.uid, address)?;
    }
    let thread = thread(tx, mailbox, m)?;
    let insere = tx.prepare_cached(
        "INSERT INTO messages(account_id,folder_id,uidvalidity,uid,message_id,sender_address,
            sender_name,recipients,subject,sent_at,received_at,flags,size,has_attachments,snippet,thread_id,
            attachment_names)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17)
         ON CONFLICT(account_id,folder_id,uidvalidity,uid) DO NOTHING",
    )?
    .execute(params![
        mailbox.account, mailbox.folder, mailbox.validity, m.uid, m.message_id, address,
        m.sender.as_ref().and_then(|s| s.name.as_ref()), serde_json::to_string(&m.recipients)?,
        m.subject, m.sent_at, m.received_at, serde_json::to_string(&m.flags)?, m.size,
        m.structure.attached, m.snippet, thread, m.structure.noms.join("\n")
    ])?;
    ranger_pieces(
        tx,
        (mailbox.account, mailbox.folder, mailbox.validity, m.uid),
        &m.structure.pieces,
    )?;
    if insere == 0
        || !m.repondable
        || mailbox.reconstruction
        || !mailbox.screen_from.is_some_and(|debut| m.uid >= debut)
    {
        return Ok(false);
    }
    crate::absence::envoi::preparer(tx, mailbox.account, mailbox.folder, mailbox.validity, m.uid)
}

/// Pièces d’une lettre dans l’index de la galerie. Une pièce déjà connue reste telle quelle.
pub(super) fn ranger_pieces(
    tx: &Transaction<'_>,
    (compte, dossier, validite, uid): (i64, i64, u32, u32),
    pieces: &[Piece],
) -> Result<(), Error> {
    let mut ecrire = tx.prepare_cached(
        "INSERT INTO message_attachments(account_id,folder_id,uidvalidity,uid,part,name,mime,family,size)
         SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9 WHERE EXISTS(SELECT 1 FROM messages
             WHERE (account_id,folder_id,uidvalidity,uid)=(?1,?2,?3,?4))
         ON CONFLICT DO NOTHING",
    )?;
    for piece in pieces {
        let famille = familles::famille(&piece.mime, piece.nom.as_deref());
        ecrire.execute(params![
            compte,
            dossier,
            validite,
            uid,
            piece.partie,
            piece.nom,
            piece.mime,
            famille,
            piece.taille
        ])?;
    }
    Ok(())
}

pub(super) fn save_batch(
    db: &mut Connection,
    mailbox: &Mailbox,
    messages: &[Header],
) -> Result<bool, Error> {
    let tx = db.transaction()?;
    tx.query_row(
        "SELECT 1 FROM folders WHERE account_id=?1 AND id=?2
           AND coalesce(rebuild_uidvalidity,uidvalidity)=?3",
        params![mailbox.account, mailbox.folder, mailbox.validity],
        |_| Ok(()),
    )?;
    let mut reponses = false;
    for message in messages {
        reponses |= insert(&tx, mailbox, message)?;
    }
    tx.commit()?;
    Ok(reponses)
}

#[derive(Serialize)]
pub(crate) struct PendingSender {
    address: String,
    name: Option<String>,
    last_subject: String,
    snippet: String,
    message_count: i64,
    revision: i64,
}

pub(super) fn pending(db: &Connection, account: i64) -> rusqlite::Result<Vec<PendingSender>> {
    db.prepare(
        "WITH pending AS (
            SELECT sender_address, sender_name, subject, snippet, uid,
                   count(*) OVER (PARTITION BY sender_address) AS total,
                   row_number() OVER (PARTITION BY sender_address ORDER BY uid DESC) AS position
            FROM routed_messages WHERE account_id=?1 AND screening_state='en_attente'
         )
         SELECT p.sender_address,p.sender_name,p.subject,p.snippet,p.total,d.revision
         FROM pending p JOIN sender_decisions d ON d.account_id=?1 AND d.address=p.sender_address
         WHERE p.position=1 ORDER BY p.uid DESC",
    )?
    .query_map([account], |r| {
        Ok(PendingSender {
            address: r.get(0)?,
            name: r.get(1)?,
            last_subject: r.get(2)?,
            snippet: r.get(3)?,
            message_count: r.get(4)?,
            revision: r.get(5)?,
        })
    })?
    .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{sync::header, test_support::TestApp};
    use async_imap::imap_proto::Response;
    use serde_json::json;

    fn message(uid: u32, id: &str, reply: &str, references: &str) -> Header {
        let fields = format!("References: {references}\r\n\r\n");
        let raw = format!(
            "* 1 FETCH (UID {uid} ENVELOPE (NIL \"Même objet\" ((\"=?UTF-8?Q?Th=C3=A9o?=\" NIL \"a\" \"RECETTE.TEST\")) NIL NIL ((NIL NIL \"b\" \"recette.test\")) NIL NIL {reply} {id}) FLAGS (\\Seen) INTERNALDATE \" 1-Jan-2025 00:00:00 +0000\" RFC822.SIZE 42 BODYSTRUCTURE (\"TEXT\" \"PLAIN\" NIL NIL NIL \"7BIT\" 4 1) BODY[HEADER.FIELDS (REFERENCES)] {{{}}}\r\n{fields})\r\n",
            fields.len()
        );
        let (_, Response::Fetch(_, attrs)) = Response::parse(raw.as_bytes()).unwrap() else {
            panic!("FETCH attendu")
        };
        header::parse(&attrs, &Default::default()).unwrap().unwrap()
    }

    mod repondeur;

    fn setup(db: &Connection) {
        db.execute_batch("INSERT INTO server_profiles(id,name,imap_host,imap_port,imap_tls,smtp_host,smtp_port,smtp_tls,domains,active,local_test) VALUES(1,'Banc','localhost',993,'implicit','localhost',465,'implicit','[]',1,1);
            INSERT INTO users VALUES(1),(2);
            INSERT INTO accounts VALUES(1,1,'alice@recette.test',1,x''),(2,2,'bob@recette.test',1,x'');
            INSERT INTO folders(id,account_id,remote_path,role,uidvalidity,uidnext)
                VALUES(1,1,'INBOX','inbox',73,10),(2,1,'Dossier',NULL,73,10),(3,2,'INBOX','inbox',73,10);
            INSERT INTO inbox_markers VALUES(1,73,5),(2,73,5);").unwrap();
    }

    #[test]
    fn routes_by_account_generation_folder_and_boundary_and_preserves_existing_choices()
    -> Result<(), Error> {
        let app = TestApp::new()?;
        let mut db = app.db.writer()?;
        setup(&db);
        let mailboxes = mailboxes(&db, 1)?;
        let (inbox, folder) = (&mailboxes[0], &mailboxes[1]);
        for mailbox in [inbox, folder] {
            let mut letters = [
                message(4, "NIL", "NIL", ""),
                message(5, "NIL", "NIL", ""),
                message(9, "NIL", "NIL", ""),
            ];
            letters[2].subject = "Dernier".into();
            letters[2].snippet = "Extrait".into();
            for _ in 0..2 {
                save_batch(&mut db, mailbox, &letters)?;
            }
        }
        assert_eq!(missing(&db, inbox, &[4, 7, 9, 42, 2, 2])?, [42, 7, 2]);
        assert_eq!(
            serde_json::to_value(pending(&db, 1)?)?,
            json!([{
                "address":"a@recette.test","name":"Théo","last_subject":"Dernier","snippet":"Extrait","message_count":2,"revision":1
            }])
        );
        assert!(pending(&db, 2)?.is_empty());
        for (state, destination) in [("accepte", Some("flux")), ("refuse", None)] {
            db.execute(
                "UPDATE sender_decisions SET state=?1,destination='flux',revision=7",
                [state],
            )?;
            save_batch(&mut db, inbox, &[message(10, "NIL", "NIL", "")])?;
            let mut q = db.prepare(
                "SELECT destination FROM routed_messages WHERE folder_id=1 ORDER BY uid",
            )?;
            let rows = q
                .query_map([], |r| r.get::<_, Option<String>>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            assert_eq!(
                rows.iter().map(Option::as_deref).collect::<Vec<_>>(),
                [destination; 4]
            );
            assert!(pending(&db, 1)?.is_empty());
        }
        assert_eq!(db.query_row("SELECT count(*) FROM routed_messages WHERE folder_id=2 AND destination IS NULL AND screening_state IS NULL",[],|r| r.get::<_,u32>(0))?,3);
        assert_eq!(
            db.query_row("SELECT revision FROM sender_decisions", [], |r| r
                .get::<_, u32>(0))?,
            7
        );
        db.execute("UPDATE folders SET uidvalidity=74 WHERE id=1", [])?;
        assert!(save_batch(&mut db, inbox, &[message(8, "NIL", "NIL", "")]).is_err());
        assert_eq!(
            db.query_row(
                "SELECT count(*) FROM routed_messages WHERE folder_id=1",
                [],
                |r| r.get::<_, u32>(0)
            )?,
            0
        );
        Ok(())
    }

    #[test]
    fn pannes_deux_arrivees_d_un_nouvel_expediteur_pendant_l_import() -> Result<(), Error> {
        let app = TestApp::new()?;
        let mut db = app.db.writer()?;
        setup(&db);
        let inbox = mailboxes(&db, 1)?.remove(0);
        let de = |uid, adresse: &str| {
            let mut lettre = message(uid, "NIL", "NIL", "");
            if let Some(expediteur) = lettre.sender.as_mut() {
                expediteur.address = adresse.into();
            }
            lettre
        };
        // L’historique s’importe par lots, du plus récent au plus ancien. Entre deux lots,
        // un nouvel expéditeur écrit une première fois, puis une seconde.
        save_batch(&mut db, &inbox, &[de(4, "noa@recette.test")])?;
        save_batch(&mut db, &inbox, &[de(6, "zoe@recette.test")])?;
        save_batch(
            &mut db,
            &inbox,
            &[de(7, "zoe@recette.test"), de(3, "zoe@recette.test")],
        )?;
        // Rejoué après un redémarrage, le dernier lot ne double rien.
        save_batch(
            &mut db,
            &inbox,
            &[de(7, "zoe@recette.test"), de(3, "zoe@recette.test")],
        )?;
        let attente = pending(&db, 1)?;
        assert_eq!(attente.len(), 1);
        assert_eq!(attente[0].address, "zoe@recette.test");
        assert_eq!(attente[0].message_count, 2);
        // Les deux arrivées attendent la décision ; l’historique de Zoé reste lisible.
        let routees = db
            .prepare("SELECT uid, destination FROM routed_messages WHERE folder_id=1 ORDER BY uid")?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<Vec<(u32, Option<String>)>>>()?;
        let reception = Some("reception".to_owned());
        assert_eq!(
            routees,
            [(3, reception.clone()), (4, reception), (6, None), (7, None)]
        );
        Ok(())
    }

    #[test]
    fn a_failed_batch_can_be_replayed_with_its_threads_and_decisions() -> Result<(), Error> {
        let app = TestApp::new()?;
        let mut db = app.db.writer()?;
        setup(&db);
        let inbox = mailboxes(&db, 1)?.remove(0);
        let letters = [
            message(6, "\"<later>\"", "\"<parent>\"", ""),
            message(5, "\"<parent>\"", "NIL", ""),
        ];
        db.execute_batch(
            "CREATE TRIGGER interrompre BEFORE INSERT ON messages WHEN NEW.uid=5
            BEGIN SELECT RAISE(ABORT, 'lot interrompu'); END;",
        )?;
        assert!(save_batch(&mut db, &inbox, &letters).is_err());
        for table in ["messages", "sender_decisions", "thread_references"] {
            assert_eq!(
                db.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r
                    .get::<_, u32>(0))?,
                0
            );
        }
        db.execute_batch("DROP TRIGGER interrompre")?;
        save_batch(&mut db, &inbox, &letters)?;
        assert_eq!(pending(&db, 1)?[0].message_count, 2);
        assert!(missing(&db, &inbox, &[5, 6])?.is_empty());
        Ok(())
    }

    #[test]
    fn merges_references_seen_out_of_order_without_collapsing_copies_or_equal_subjects()
    -> Result<(), Error> {
        let app = TestApp::new()?;
        let mut db = app.db.writer()?;
        setup(&db);
        for account in [1, 2] {
            let inbox = mailboxes(&db, account)?.remove(0);
            for (uid, id, reply, refs) in [
                (9, "\"<child-b>\"", "\"<b>\"", ""),
                (8, "\"<child-a>\"", "NIL", "<a>"),
                (7, "\"<bridge>\"", "\"<b>\"", "<a>"),
                (4, "\"<a>\"", "NIL", ""),
                (3, "\"<a>\"", "NIL", ""),
                (2, "NIL", "NIL", ""),
                (1, "NIL", "NIL", ""),
            ] {
                save_batch(&mut db, &inbox, &[message(uid, id, reply, refs)])?;
            }
            let mut q=db.prepare("SELECT count(*) FROM messages WHERE account_id=?1 GROUP BY thread_id ORDER BY count(*)")?;
            let counts = q
                .query_map([account], |r| r.get::<_, u32>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            assert_eq!(counts, [1, 1, 5]);
        }
        assert_eq!(
            db.query_row("SELECT count(DISTINCT thread_id) FROM messages", [], |r| {
                r.get::<_, u32>(0)
            })?,
            6
        );
        Ok(())
    }
    #[test]
    fn la_copie_d_un_brouillon_reste_hors_des_conversations() -> Result<(), Error> {
        let app = TestApp::new()?;
        let mut db = app.db.writer()?;
        setup(&db);
        db.execute_batch(
            "INSERT INTO folders(id,account_id,remote_path,role,uidvalidity,uidnext)
                 VALUES(4,1,'Brouillons','drafts',73,10)",
        )?;
        let boites = mailboxes(&db, 1)?;
        let inbox = &boites[0];
        let brouillons = boites.iter().find(|boite| boite.folder == 4).unwrap();
        save_batch(&mut db, inbox, &[message(5, "\"<parent>\"", "NIL", "")])?;
        // La réponse en cours d’écriture cite la conversation sans la rejoindre.
        let reponse = || message(6, "\"<reponse>\"", "\"<parent>\"", "");
        save_batch(&mut db, brouillons, &[reponse()])?;
        let fils = |db: &Connection| -> Result<Vec<(i64, String)>, Error> {
            Ok(db
                .prepare("SELECT folder_id,thread_id FROM messages ORDER BY folder_id,uid")?
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
                .collect::<rusqlite::Result<_>>()?)
        };
        assert_eq!(
            fils(&db)?,
            [
                (1, "1/id/parent".to_owned()),
                (4, "1/uid/4/73/6".to_owned())
            ]
        );
        let liens: u32 =
            db.query_row("SELECT count(*) FROM thread_references", [], |r| r.get(0))?;
        assert_eq!(liens, 1);
        // Une fois envoyée, la même réponse rejoint la conversation depuis la Réception.
        save_batch(&mut db, inbox, &[reponse()])?;
        assert_eq!(
            fils(&db)?,
            [
                (1, "1/id/parent".to_owned()),
                (1, "1/id/parent".to_owned()),
                (4, "1/uid/4/73/6".to_owned())
            ]
        );
        Ok(())
    }

    #[test]
    fn garde_les_noms_des_pieces_lus_dans_la_structure() -> Result<(), Error> {
        let app = TestApp::new()?;
        let mut db = app.db.writer()?;
        setup(&db);
        let dossier = &mailboxes(&db, 1)?[1];
        let mut jointe = message(4, "NIL", "NIL", "");
        jointe.structure.attached = true;
        jointe.structure.noms = vec!["devis.pdf".into(), "plan.png".into()];
        save_batch(&mut db, dossier, &[jointe, message(5, "NIL", "NIL", "")])?;
        let noms = db
            .prepare("SELECT uid,attachment_names FROM messages ORDER BY uid")?
            .query_map([], |r| {
                Ok((r.get::<_, u32>(0)?, r.get::<_, Option<String>>(1)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        assert_eq!(
            noms,
            [
                (4, Some("devis.pdf\nplan.png".to_owned())),
                (5, Some(String::new()))
            ]
        );
        Ok(())
    }

    #[test]
    fn range_les_pieces_lues_dans_l_index_de_la_galerie_une_seule_fois() -> Result<(), Error> {
        let app = TestApp::new()?;
        let mut db = app.db.writer()?;
        setup(&db);
        let dossier = &mailboxes(&db, 1)?[1];
        let mut jointe = message(4, "NIL", "NIL", "");
        jointe.structure.attached = true;
        jointe.structure.pieces = vec![
            Piece {
                partie: "2".into(),
                nom: Some("devis.bin".into()),
                mime: "application/pdf".into(),
                taille: 1200,
            },
            Piece {
                partie: "3".into(),
                nom: None,
                mime: "application/octet-stream".into(),
                taille: 0,
            },
        ];
        save_batch(&mut db, dossier, &[jointe])?;
        // Relue, la même lettre ne double pas ses pièces.
        let mut encore = message(4, "NIL", "NIL", "");
        encore.structure.pieces = vec![Piece {
            partie: "2".into(),
            nom: Some("autre.zip".into()),
            mime: "application/zip".into(),
            taille: 1,
        }];
        save_batch(&mut db, dossier, &[encore])?;
        let pieces = db
            .prepare(
                "SELECT uid,part,name,mime,family,size FROM message_attachments ORDER BY part",
            )?
            .query_map([], |r| {
                Ok((
                    r.get::<_, u32>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, i64>(5)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        assert_eq!(
            pieces,
            [
                (
                    4,
                    "2".into(),
                    Some("devis.bin".into()),
                    "application/pdf".into(),
                    "pdf".into(),
                    1200
                ),
                (
                    4,
                    "3".into(),
                    None,
                    "application/octet-stream".into(),
                    "autre".into(),
                    0
                )
            ]
        );
        // Une pièce sans lettre n’entre pas dans l’index.
        let tx = db.transaction()?;
        ranger_pieces(
            &tx,
            (1, dossier.folder, dossier.validity, 99),
            &[Piece {
                partie: "2".into(),
                nom: None,
                mime: "image/png".into(),
                taille: 1,
            }],
        )?;
        tx.commit()?;
        let total: i64 =
            db.query_row("SELECT count(*) FROM message_attachments", [], |r| r.get(0))?;
        assert_eq!(total, 2);
        Ok(())
    }
}
