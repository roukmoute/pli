use super::*;
use crate::test_support::{BOITES_DE_TEST, TestApp};

#[test]
fn ne_modifie_que_les_lettres_changees_du_dossier_et_preserve_les_actions_concurrentes()
-> Result<(), Error> {
    let app = TestApp::new()?;
    let mut db = app.db.writer()?;
    db.execute_batch(BOITES_DE_TEST)?;
    for (folder, account, uid) in [
        (1, 1, 1),
        (1, 1, 2),
        (1, 1, 3),
        (1, 1, 4),
        (1, 1, 5),
        (3, 2, 1),
    ] {
        db.execute("INSERT INTO messages(account_id,folder_id,uidvalidity,uid,thread_id,recipients,subject,received_at,flags,size,has_attachments,snippet)
            VALUES(?1,?2,1,?3,?3,'{}','Courrier',0,'[]',0,0,'')", params![account,folder,uid])?;
    }
    let boite = crate::sync::messages::mailboxes(&db, 1)?
        .into_iter()
        .find(|m| m.inbox)
        .unwrap();
    let anciens = connus(&db, &boite, 0)?;
    assert_eq!(
        connus(&db, &boite, 3)?
            .iter()
            .map(|p| p.0)
            .collect::<Vec<_>>(),
        [4, 5]
    );
    db.execute(
        "UPDATE messages SET flags=?1 WHERE folder_id=1 AND uid=4",
        [r#"["$Forwarded"]"#],
    )?;
    let attendus = BTreeMap::from([(1, vec![r"\Seen".into()]), (2, Vec::new()), (4, Vec::new())]);
    db.execute(
        "INSERT INTO operations(account_id,id,kind) VALUES(1,'rangement','lu')",
        [],
    )?;
    db.execute("INSERT INTO operation_targets VALUES(1,0,'5')", [])?;
    db.execute("INSERT INTO operation_messages(operation,position,folder_id,uidvalidity,uid,previous) VALUES(1,0,1,1,5,0)",[])?;
    appliquer(&mut db, &boite, anciens, &attendus)?;
    assert_eq!(
        db.query_row(
            "SELECT group_concat(uid,',' ORDER BY uid) FROM messages WHERE folder_id=1",
            [],
            |r| r.get::<_, String>(0)
        )?,
        "1,2,4,5"
    );
    assert_eq!(
        db.query_row(
            "SELECT json_extract(flags,'$[0]') FROM messages WHERE folder_id=1 AND uid=1",
            [],
            |r| r.get::<_, String>(0)
        )?,
        r"\Seen"
    );
    assert_eq!(
        db.query_row("SELECT flags FROM messages WHERE folder_id=3", [], |r| {
            r.get::<_, String>(0)
        })?,
        "[]"
    );
    assert_eq!(
        durables(vec![r"\Seen".into(), r"\Recent".into(), r"\Flagged".into()]),
        [r"\Flagged", r"\Seen"]
    );
    Ok(())
}
