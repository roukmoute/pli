//! Bascule d’un dossier reconstruit vers sa nouvelle génération IMAP.
//!
//! Une lettre de l’ancienne génération retrouve sa nouvelle copie quand le rapprochement
//! est certain : même Message-ID, même date d’envoi et même taille, sans autre candidat
//! d’un côté ni de l’autre. Elle lui transmet alors ce que Pli sait d’elle. Sinon, rien
//! n’est rattaché. Toute la bascule tient dans une écriture : les vues ne changent qu’une fois.

use rusqlite::{Connection, OptionalExtension, params};

use crate::Error;

// ?1 compte, ?2 dossier, ?3 génération montrée jusqu’ici, ?4 génération reconstruite.
const ETAPES: &[&str] = &[
    "CREATE TEMP TABLE IF NOT EXISTS rapprochement(
        ancien INTEGER PRIMARY KEY, nouveau INTEGER NOT NULL UNIQUE)",
    "DELETE FROM temp.rapprochement",
    "WITH anciens AS (
        SELECT uid,message_id,sent_at,size,count(*) OVER (PARTITION BY message_id,sent_at,size) AS n
        FROM messages WHERE account_id=?1 AND folder_id=?2 AND uidvalidity=?3 AND message_id IS NOT NULL
     ), nouveaux AS (
        SELECT uid,message_id,sent_at,size,count(*) OVER (PARTITION BY message_id,sent_at,size) AS n
        FROM messages WHERE account_id=?1 AND folder_id=?2 AND uidvalidity=?4 AND message_id IS NOT NULL
     )
     INSERT INTO temp.rapprochement(ancien,nouveau)
     SELECT a.uid,b.uid FROM anciens a JOIN nouveaux b
       ON b.message_id=a.message_id AND b.sent_at IS a.sent_at AND b.size=a.size
     WHERE a.n=1 AND b.n=1",
    // La destination ponctuelle, le placement et l’origine d’une lettre jetée suivent la
    // lettre. Une opération encore en attente garde aussi son effet attendu à l’écran.
    "UPDATE messages SET own_destination=a.own_destination,placed=a.placed,
        origin_folder=a.origin_folder,opened_at=a.opened_at,
        flags=CASE WHEN r.attente THEN a.flags ELSE messages.flags END,
        moving=CASE WHEN r.attente THEN a.moving ELSE messages.moving END
     FROM (SELECT t.ancien,t.nouveau,EXISTS (SELECT 1 FROM operation_messages om
             JOIN operations o ON o.seq=om.operation
             WHERE (om.folder_id,om.uidvalidity,om.uid)=(?2,?3,t.ancien)
               AND om.result='en_attente' AND o.state='en_attente') AS attente
           FROM temp.rapprochement t) r
     JOIN messages a ON (a.account_id,a.folder_id,a.uidvalidity,a.uid)=(?1,?2,?3,r.ancien)
     WHERE (messages.account_id,messages.folder_id,messages.uidvalidity,messages.uid)=(?1,?2,?4,r.nouveau)",
    // Le corps déjà rendu et ses images restent en cache.
    "INSERT OR IGNORE INTO message_bodies(account_id,folder_id,uidvalidity,uid,render_version,content)
     SELECT b.account_id,b.folder_id,?4,r.nouveau,b.render_version,b.content
     FROM message_bodies b JOIN temp.rapprochement r ON r.ancien=b.uid
     WHERE (b.account_id,b.folder_id,b.uidvalidity)=(?1,?2,?3)",
    // Son texte indexé l’accompagne : la lettre reste trouvable par sa recherche.
    "UPDATE message_search SET body=(SELECT s.body FROM temp.rapprochement r
         JOIN messages a ON (a.account_id,a.folder_id,a.uidvalidity,a.uid)=(?1,?2,?3,r.ancien)
         JOIN message_search s ON s.rowid=a.rowid
         JOIN messages n ON (n.account_id,n.folder_id,n.uidvalidity,n.uid)=(?1,?2,?4,r.nouveau)
         WHERE n.rowid=message_search.rowid)
     WHERE rowid IN (SELECT n.rowid FROM temp.rapprochement r
         JOIN messages n ON (n.account_id,n.folder_id,n.uidvalidity,n.uid)=(?1,?2,?4,r.nouveau))",
    "UPDATE OR IGNORE message_images SET uidvalidity=?4,uid=r.nouveau FROM temp.rapprochement r
     WHERE (message_images.account_id,message_images.folder_id,message_images.uidvalidity)=(?1,?2,?3)
       AND message_images.uid=r.ancien",
    // Une opération en attente suit ses lettres rapprochées.
    "UPDATE OR IGNORE operation_messages SET uidvalidity=?4,uid=r.nouveau FROM temp.rapprochement r
     WHERE (operation_messages.folder_id,operation_messages.uidvalidity)=(?2,?3)
       AND operation_messages.uid=r.ancien AND operation_messages.result='en_attente'
       AND operation_messages.operation IN
           (SELECT seq FROM operations WHERE account_id=?1 AND state='en_attente')",
    "UPDATE operation_targets SET target=?2||'-'||?4||'-'||r.nouveau FROM temp.rapprochement r
     WHERE operation_targets.target=?2||'-'||?3||'-'||r.ancien AND operation_targets.operation IN
           (SELECT seq FROM operations WHERE account_id=?1 AND state='en_attente')",
    // Ce qui vise encore l’ancienne génération n’atteindra jamais la lettre qui a repris l’UID.
    "UPDATE operations SET a_verifier=1 WHERE account_id=?1 AND state='en_attente' AND seq IN
        (SELECT operation FROM operation_messages
         WHERE (folder_id,uidvalidity)=(?2,?3) AND result='en_attente')",
    "UPDATE drafts SET origin=?2||'-'||?4||'-'||r.nouveau FROM temp.rapprochement r
     WHERE drafts.account_id=?1 AND drafts.origin=?2||'-'||?3||'-'||r.ancien",
    // Un fil sans Message-ID est nommé d’après l’UID de sa lettre.
    "UPDATE OR IGNORE thread_marks SET thread_id=?1||'/uid/'||?2||'/'||?4||'/'||r.nouveau
     FROM temp.rapprochement r
     WHERE thread_marks.account_id=?1 AND thread_marks.thread_id=?1||'/uid/'||?2||'/'||?3||'/'||r.ancien",
    "UPDATE OR IGNORE workflow_threads SET thread_id=?1||'/uid/'||?2||'/'||?4||'/'||r.nouveau
     FROM temp.rapprochement r
     WHERE workflow_threads.account_id=?1 AND workflow_threads.thread_id=?1||'/uid/'||?2||'/'||?3||'/'||r.ancien",
    // Le repère du tri passe juste après la dernière lettre rapprochée qui le précédait,
    // sinon avant la première qui le suivait. Sans aucun rapprochement, toute la boîte
    // le précède, comme au rattachement.
    "UPDATE inbox_markers SET uidvalidity=?4, uidnext=coalesce(
        (SELECT max(r.nouveau)+1 FROM temp.rapprochement r WHERE r.ancien<inbox_markers.uidnext),
        (SELECT min(r.nouveau) FROM temp.rapprochement r WHERE r.ancien>=inbox_markers.uidnext),
        (SELECT rebuild_uidnext FROM folders WHERE id=?2))
     WHERE account_id=?1 AND uidvalidity=?3
       AND EXISTS (SELECT 1 FROM folders WHERE id=?2 AND role='inbox')",
    "UPDATE folders SET uidvalidity=?4,uidnext=coalesce(rebuild_uidnext,uidnext),
        rebuild_uidvalidity=NULL,rebuild_uidnext=NULL
     WHERE account_id=?1 AND id=?2",
    // Un expéditeur inconnu arrivé après le repère attend une décision, comme à l’import.
    "INSERT INTO sender_decisions(account_id,address)
     SELECT DISTINCT m.account_id,m.sender_address FROM messages m
     JOIN inbox_markers b ON b.account_id=m.account_id AND b.uidvalidity=m.uidvalidity
     JOIN folders f ON f.id=m.folder_id AND f.role='inbox'
     WHERE (m.account_id,m.folder_id,m.uidvalidity)=(?1,?2,?4) AND m.uid>=b.uidnext
       AND NOT m.placed AND m.sender_address IS NOT NULL
     ON CONFLICT(account_id,address) DO NOTHING",
    "DELETE FROM messages WHERE account_id=?1 AND folder_id=?2 AND uidvalidity IS NOT ?4",
    "DELETE FROM temp.rapprochement",
];

/// Bascule le dossier sur la génération reconstruite. Sans reconstruction en cours,
/// ne fait rien.
pub(crate) fn basculer(db: &mut Connection, compte: i64, dossier: i64) -> Result<(), Error> {
    let tx = db.transaction()?;
    let generations: Option<(Option<u32>, u32)> = tx
        .query_row(
            "SELECT uidvalidity,rebuild_uidvalidity FROM folders
             WHERE account_id=?1 AND id=?2 AND rebuild_uidvalidity IS NOT NULL",
            params![compte, dossier],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((ancienne, nouvelle)) = generations else {
        return Ok(());
    };
    for etape in ETAPES {
        let mut requete = tx.prepare(etape)?;
        let attendus = requete.parameter_count();
        let valeurs = params![compte, dossier, ancienne, nouvelle];
        requete.execute(&valeurs[..attendus])?;
    }
    tx.commit()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{BOITES_DE_TEST, TestApp};

    // Génération, UID, Message-ID, date d’envoi, taille et expéditeur, dans la Réception d’Alice.
    type Lettre = (u32, u32, Option<&'static str>, i64, i64, &'static str);
    const LETTRES: &[Lettre] = &[
        (1, 3, Some("a@x"), 100, 10, "anne@recette.test"),
        (1, 4, Some("b@x"), 200, 20, "bob@recette.test"),
        (1, 5, None, 250, 25, "anne@recette.test"),
        (1, 12, Some("c@x"), 300, 30, "caisse@recette.test"),
        (1, 13, Some("d@x"), 400, 40, "anne@recette.test"),
        (2, 1, Some("a@x"), 100, 10, "anne@recette.test"),
        (2, 2, Some("b@x"), 200, 20, "bob@recette.test"),
        (2, 3, Some("b@x"), 200, 20, "bob@recette.test"),
        (2, 4, Some("c@x"), 300, 30, "caisse@recette.test"),
        (2, 5, Some("e@x"), 500, 50, "eve@recette.test"),
    ];

    fn banc() -> Result<TestApp, Error> {
        let app = TestApp::new()?;
        let db = app.db.writer()?;
        db.execute_batch(BOITES_DE_TEST)?;
        db.execute_batch(
            "INSERT INTO sender_decisions(account_id,address,state,destination)
                VALUES(1,'caisse@recette.test','accepte','justificatifs');",
        )?;
        for (generation, uid, id, date, taille, expediteur) in LETTRES {
            let fil = match id {
                Some(id) => format!("1/id/{id}"),
                None => format!("1/uid/1/{generation}/{uid}"),
            };
            db.execute(
                "INSERT INTO messages(account_id,folder_id,uidvalidity,uid,message_id,sender_address,
                    recipients,subject,sent_at,received_at,flags,size,has_attachments,snippet,thread_id)
                 VALUES(1,1,?1,?2,?3,?4,'{}','Lettre',?5,?5,'[]',?6,0,'',?7)",
                params![generation, uid, id, expediteur, date, taille, fil],
            )?;
        }
        drop(db);
        Ok(app)
    }

    fn valeurs(app: &TestApp, sql: &str) -> Result<Vec<String>, Error> {
        let db = app.db.reader()?;
        let mut requete = db.prepare(sql)?;
        Ok(requete
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?)
    }

    fn revision(app: &TestApp) -> Result<i64, Error> {
        Ok(app.db.reader()?.query_row(
            "SELECT revision FROM account_revisions WHERE account_id=1",
            [],
            |r| r.get(0),
        )?)
    }

    #[test]
    fn une_generation_en_reconstruction_reste_invisible_jusqu_a_la_bascule() -> Result<(), Error> {
        let app = TestApp::new()?;
        app.db.writer()?.execute_batch(BOITES_DE_TEST)?;
        let ajouter = |generation: u32, uid: u32| -> Result<(), Error> {
            app.db.writer()?.execute(
                "INSERT INTO messages(account_id,folder_id,uidvalidity,uid,recipients,subject,
                    received_at,flags,size,has_attachments,snippet,thread_id)
                 VALUES(1,2,?1,?2,'{}','Lettre',0,'[]',0,0,'',?3)",
                params![generation, uid, format!("fil-{generation}-{uid}")],
            )?;
            Ok(())
        };
        ajouter(1, 1)?;
        let avant = revision(&app)?;
        app.db.writer()?.execute_batch(
            "UPDATE folders SET rebuild_uidvalidity=2,rebuild_uidnext=3 WHERE id=2",
        )?;
        ajouter(2, 1)?;
        ajouter(2, 2)?;
        app.db.writer()?.execute_batch(
            "UPDATE messages SET flags='[\"\\\\Seen\"]' WHERE folder_id=2 AND uidvalidity=2 AND uid=1;
             DELETE FROM messages WHERE folder_id=2 AND uidvalidity=2 AND uid=2;",
        )?;
        assert_eq!(revision(&app)?, avant);
        assert_eq!(
            valeurs(
                &app,
                "SELECT item FROM list_threads WHERE scope='dossier/2'"
            )?,
            ["fil-1-1"]
        );
        basculer(&mut *app.db.writer()?, 1, 2)?;
        assert_ne!(revision(&app)?, avant);
        assert_eq!(
            valeurs(
                &app,
                "SELECT item FROM list_threads WHERE scope='dossier/2'"
            )?,
            ["fil-2-1"]
        );
        assert_eq!(
            valeurs(
                &app,
                "SELECT uidvalidity||'/'||uidnext||'/'||(rebuild_uidvalidity IS NULL) FROM folders WHERE id=2"
            )?,
            ["2/3/1"]
        );
        // Sans reconstruction en cours, la bascule ne fait rien.
        let apres = revision(&app)?;
        basculer(&mut *app.db.writer()?, 1, 2)?;
        assert_eq!(revision(&app)?, apres);
        Ok(())
    }

    #[test]
    fn la_bascule_rattache_les_seules_lettres_certaines_et_garde_ce_que_pli_sait_d_elles()
    -> Result<(), Error> {
        let app = banc()?;
        let db = app.db.writer()?;
        db.execute_batch(
            "UPDATE messages SET own_destination='flux',opened_at=123456 WHERE uidvalidity=1 AND uid=3;
             INSERT INTO message_bodies VALUES(1,1,1,3,2,'Corps rendu');
             UPDATE message_search SET body='Tondeuse comprise'
                 WHERE rowid=(SELECT rowid FROM messages WHERE uidvalidity=1 AND uid=3);
             INSERT INTO message_images VALUES(1,1,1,3,1,'image/png',x'00');
             INSERT INTO thread_marks VALUES(1,'1/id/a@x','de_cote'),(1,'1/uid/1/1/5','repondre_plus_tard');
             INSERT INTO drafts(account_id,id,identity,recipients,subject,body_text,body_html,origin)
                VALUES(1,'reponse','alice@recette.test','{}','Re','','','1-1-3'),
                      (1,'autre','alice@recette.test','{}','Re','','','1-1-4');
             INSERT INTO operations(account_id,id,kind) VALUES(1,'lue','lu'),(1,'ambigue','lu');
             INSERT INTO operation_targets VALUES(1,0,'1-1-3'),(2,0,'1-1-4');
             INSERT INTO operation_messages(operation,position,folder_id,uidvalidity,uid,previous)
                VALUES(1,0,1,1,3,0),(2,0,1,1,4,0);
             UPDATE messages SET flags='[\"\\\\Seen\"]' WHERE uidvalidity=1 AND uid IN (3,4);
             UPDATE folders SET rebuild_uidvalidity=2,rebuild_uidnext=6 WHERE id=1;",
        )?;
        drop(db);
        basculer(&mut *app.db.writer()?, 1, 1)?;
        assert_eq!(
            valeurs(
                &app,
                "SELECT uid||':'||opened_at FROM messages WHERE opened_at IS NOT NULL"
            )?,
            ["1:123456"]
        );
        assert_eq!(
            valeurs(
                &app,
                "SELECT uidvalidity||'-'||uid||'-'||coalesce(own_destination,'')||'-'||flags
                 FROM messages WHERE folder_id=1 ORDER BY uid"
            )?,
            [
                r#"2-1-flux-["\\Seen"]"#,
                "2-2--[]",
                "2-3--[]",
                "2-4--[]",
                "2-5--[]"
            ]
        );
        assert_eq!(
            valeurs(
                &app,
                "SELECT uidvalidity||'-'||uid||'-'||content FROM message_bodies"
            )?,
            ["2-1-Corps rendu"]
        );
        assert_eq!(
            valeurs(
                &app,
                "SELECT m.uidvalidity||'-'||m.uid||'-'||s.body FROM message_search s
                 JOIN messages m ON m.rowid=s.rowid WHERE s.body!=''"
            )?,
            ["2-1-Tondeuse comprise"]
        );
        assert_eq!(
            valeurs(&app, "SELECT uidvalidity||'-'||uid FROM message_images")?,
            ["2-1"]
        );
        assert_eq!(
            valeurs(&app, "SELECT origin FROM drafts ORDER BY id")?,
            ["1-1-4", "1-2-1"]
        );
        // Les marques de piles suivent leur fil : celle d’une lettre sans Message-ID reste
        // attachée à l’ancien UID, que plus rien ne désigne.
        assert_eq!(
            valeurs(
                &app,
                "SELECT thread_id FROM thread_marks ORDER BY thread_id"
            )?,
            ["1/id/a@x", "1/uid/1/1/5"]
        );
        assert_eq!(
            valeurs(
                &app,
                "SELECT o.id||':'||o.a_verifier||':'||t.target||':'||m.uidvalidity||'-'||m.uid
                 FROM operations o JOIN operation_targets t ON t.operation=o.seq
                 JOIN operation_messages m ON m.operation=o.seq ORDER BY o.seq"
            )?,
            ["lue:0:1-2-1:2-1", "ambigue:1:1-1-4:1-4"]
        );
        // Le repère suit la lettre rapprochée qui le précédait : les copies ambiguës et la
        // nouvelle lettre passent par le tri, la lettre d’un expéditeur admis garde sa place.
        assert_eq!(
            valeurs(
                &app,
                "SELECT uidvalidity||'-'||uidnext FROM inbox_markers WHERE account_id=1"
            )?,
            ["2-2"]
        );
        assert_eq!(
            valeurs(
                &app,
                "SELECT address||':'||state FROM sender_decisions ORDER BY address"
            )?,
            [
                "bob@recette.test:en_attente",
                "caisse@recette.test:accepte",
                "eve@recette.test:en_attente"
            ]
        );
        // La marque de pile, la destination ponctuelle et la décision du tri tiennent ;
        // les lettres qui n’ont pas pu être rattachées attendent dans le tri.
        assert_eq!(
            valeurs(
                &app,
                "SELECT scope||':'||item FROM list_threads ORDER BY scope,item"
            )?,
            [
                "de_cote:1/id/a@x",
                "dossier/1:1/id/a@x",
                "dossier/1:1/id/c@x",
                "flux:1/id/a@x",
                "justificatifs:1/id/c@x",
                "tri:bob@recette.test",
                "tri:eve@recette.test"
            ]
        );
        Ok(())
    }

    #[test]
    fn sans_rapprochement_toute_la_reception_precede_le_repere() -> Result<(), Error> {
        let app = banc()?;
        app.db.writer()?.execute_batch(
            "DELETE FROM messages WHERE uidvalidity=2 AND message_id IN ('a@x','c@x');
             UPDATE folders SET rebuild_uidvalidity=2,rebuild_uidnext=6 WHERE id=1;",
        )?;
        basculer(&mut *app.db.writer()?, 1, 1)?;
        assert_eq!(
            valeurs(
                &app,
                "SELECT uidvalidity||'-'||uidnext FROM inbox_markers WHERE account_id=1"
            )?,
            ["2-6"]
        );
        assert_eq!(
            valeurs(
                &app,
                "SELECT address FROM sender_decisions ORDER BY address"
            )?,
            ["caisse@recette.test"]
        );
        Ok(())
    }

    #[test]
    fn le_repere_se_place_avant_la_premiere_lettre_rapprochee_qui_le_suivait() -> Result<(), Error>
    {
        let app = banc()?;
        app.db.writer()?.execute_batch(
            "DELETE FROM messages WHERE uidvalidity=2 AND message_id='a@x';
             UPDATE folders SET rebuild_uidvalidity=2,rebuild_uidnext=6 WHERE id=1;",
        )?;
        basculer(&mut *app.db.writer()?, 1, 1)?;
        assert_eq!(
            valeurs(
                &app,
                "SELECT uidvalidity||'-'||uidnext FROM inbox_markers WHERE account_id=1"
            )?,
            ["2-4"]
        );
        Ok(())
    }
}
