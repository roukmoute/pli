//! Une nouvelle génération de la Réception se reconstruit sans doublon.

use super::*;

// Découverte puis import des deux lettres d’Anne sous la génération donnée.
fn connexion(generation: u32) -> Dialogue {
    let mut dialogue = list_dialog(generation, 3, false, "");
    dialogue.push(ok(
        r#"EXAMINE "INBOX""#,
        &format!("* OK [UIDVALIDITY {generation}] génération\r\n* OK [UIDNEXT 3] prochain\r\n"),
    ));
    dialogue.push(ok("UID SEARCH UID 1:2", "* SEARCH 1 2\r\n"));
    dialogue.push(ok(
        &format!("UID FETCH 2,1 {ITEMS}"),
        &format!("{}{}", header(2), header(1)),
    ));
    dialogue.push(ok(
        "UID FETCH 2,1 (UID BODY.PEEK[1])",
        "* 1 FETCH (UID 2 BODY[1] {6}\r\nSuite.)\r\n* 2 FETCH (UID 1 BODY[1] {6}\r\nDébut)\r\n",
    ));
    dialogue.push(ok("LOGOUT", "* BYE fin\r\n"));
    dialogue
}

fn valeurs(app: &TestApp, sql: &str) -> Result<Vec<String>, Error> {
    let db = app.db.reader()?;
    let mut requete = db.prepare(sql)?;
    Ok(requete
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?)
}

#[tokio::test]
async fn une_nouvelle_generation_reconstruit_la_reception_sans_doublon_et_garde_le_tri()
-> Result<(), Error> {
    let app = TestApp::new()?;
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    add_profile(&app, listener.local_addr()?.port(), true)?;
    // La veille découvre la nouvelle génération ; la synchronisation repart aussitôt.
    let mut veille = login_dialog("OK welcome");
    veille.push(ok(
        r#"EXAMINE "INBOX""#,
        "* OK [UIDVALIDITY 14] nouvelle\r\n* OK [UIDNEXT 3] prochain\r\n",
    ));
    let (fini, mut termines) = tokio::sync::mpsc::unbounded_channel();
    let peer = tokio::spawn(async move {
        for dialogue_attendu in [connexion(13), veille, connexion(14)] {
            dialogue(listener.accept().await.unwrap().0, dialogue_attendu).await;
            fini.send(()).unwrap();
        }
    });
    let router = routes(&app, true, config());
    let lettres = "SELECT uidvalidity||'-'||uid FROM messages ORDER BY uidvalidity,uid";
    request(&router, Method::POST, URL, None, credentials(ALICE)).await;
    tokio::time::timeout(Duration::from_secs(5), termines.recv()).await?;
    tokio::time::timeout(Duration::from_secs(5), async {
        while valeurs(&app, lettres).unwrap().len() < 2 {
            tokio::task::yield_now().await;
        }
    })
    .await?;
    // Pli sait déjà quelque chose de la première lettre.
    app.db.writer()?.execute_batch(
        "INSERT INTO message_bodies VALUES(1,1,13,1,2,'Corps rendu');
         UPDATE messages SET own_destination='flux' WHERE uid=1;",
    )?;
    next_poll().await;
    for _ in 0..2 {
        tokio::time::timeout(Duration::from_secs(5), termines.recv()).await?;
    }
    tokio::time::timeout(Duration::from_secs(5), async {
        while valeurs(
            &app,
            "SELECT uidvalidity||'' FROM folders WHERE role='inbox'",
        )
        .unwrap()
            != ["14"]
        {
            tokio::task::yield_now().await;
        }
    })
    .await?;
    peer.await?;
    assert_eq!(valeurs(&app, lettres)?, ["14-1", "14-2"]);
    assert_eq!(
        valeurs(
            &app,
            "SELECT uidvalidity||'-'||uid||':'||content FROM message_bodies"
        )?,
        ["14-1:Corps rendu"]
    );
    assert_eq!(
        valeurs(&app, "SELECT uidvalidity||'/'||uidnext FROM inbox_markers")?,
        ["14/3"]
    );
    assert_eq!(
        valeurs(
            &app,
            "SELECT scope||':'||item FROM list_threads ORDER BY scope,item"
        )?,
        [
            "dossier/1:1/id/1@recette.test",
            "dossier/1:1/id/2@recette.test",
            "favoris:1/id/1@recette.test",
            "favoris:1/id/2@recette.test",
            "flux:1/id/1@recette.test",
            "reception:1/id/2@recette.test"
        ]
    );
    Ok(())
}
