use super::*;

#[tokio::test]
async fn une_visite_releve_son_dossier_et_le_releve_periodique_se_rearme() -> Result<(), Error> {
    let app = TestApp::new()?;
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    add_profile(&app, listener.local_addr()?.port(), true)?;
    let router = routes(&app, true, config());
    let client = router.clone();
    let db = app.db.clone();
    let (session, identite) = tokio::sync::oneshot::channel::<(i64, String)>();
    let peer = tokio::spawn(async move {
        let noms = "* LIST () \"/\" Archives\r\n* LIST () \"/\" Projets\r\n";
        let mut initial = liste_idle(1, noms);
        initial.extend([
            status("Archives", 13, 1),
            status("Projets", 13, 1),
            ok("LOGOUT", ""),
        ]);
        dialogue(listener.accept().await?.0, initial).await;

        // La veille ouvre sa propre connexion : sans elle, le test échoue au lieu d’attendre.
        let veille = tokio::time::timeout(ATTENTE_MAX, listener.accept())
            .await??
            .0;
        let mut io = BufReader::new(tls_acceptor().accept(veille).await?);
        io.write_all(b"* OK recette\r\n").await?;
        for (c, r) in login_dialog("OK prêt").into_iter().chain([examine(1)]) {
            echanger(&mut io, &c, &r).await?;
        }
        let tag = echanger(&mut io, "IDLE", "+ en veille\r\n").await?;
        let (compte, cookie) = identite.await?;
        let dossier = |nom: &str| {
            db.reader()?
                .query_row(
                    "SELECT id FROM folders WHERE account_id=? AND remote_path=?",
                    rusqlite::params![compte, nom],
                    |r| r.get::<_, i64>(0),
                )
                .map_err(Error::from)
        };
        let autre_compte = 802;
        assert_ne!(compte, autre_compte);
        db.visites().send((autre_compte, dossier("Archives")?))?;
        let page = format!("/api/v1/folders/{}/messages", dossier("Projets")?);
        assert_eq!(
            request(&client, Method::GET, &page, Some(&cookie), Value::Null)
                .await
                .status,
            StatusCode::OK
        );
        terminer_veille(&mut io, &tag).await?;
        let verifier = |nom: &str, uid_suivant| {
            let (_, reponse) = examine(uid_suivant);
            (format!("EXAMINE \"{nom}\""), reponse)
        };
        let drapeaux = || {
            ok(
                "UID FETCH 1 (UID FLAGS)",
                "* 1 FETCH (UID 1 FLAGS (\\Flagged))\r\n",
            )
        };
        let mut releve = vec![
            // Le serveur fournit la prochaine valeur valide dans STATUS.
            verifier("Projets", 0),
            status("Projets", 13, 2),
            ok("UID SEARCH UID 1:1", "* SEARCH 1\r\n"),
        ];
        releve.extend(batch(&[1], 1));
        releve.extend([drapeaux(), examine(1)]);
        for (c, r) in releve {
            echanger(&mut io, &c, &r).await?;
        }

        let tag = echanger(&mut io, "IDLE", "+ en veille\r\n").await?;
        let objet: String = db.reader()?.query_row(
            "SELECT subject FROM messages WHERE account_id=? AND folder_id=? AND uid=1",
            rusqlite::params![compte, dossier("Projets")?],
            |r| r.get(0),
        )?;
        assert_eq!(objet, "Lettre 1");
        // Laisser le client recevoir l'accord IDLE avant d'avancer l'horloge.
        assert!(
            tokio::time::timeout(Duration::from_millis(100), io.fill_buf())
                .await
                .is_err()
        );
        tokio::time::pause();
        tokio::time::advance(Duration::from_secs(181)).await;
        tokio::time::resume();
        terminer_veille(&mut io, &tag).await?;
        for (c, r) in [
            verifier("Archives", 1),
            verifier("Projets", 2),
            drapeaux(),
            examine(1),
        ] {
            echanger(&mut io, &c, &r).await?;
        }
        echanger(&mut io, "IDLE", "+ en veille\r\n").await?;
        // Un délai réarmé dans le passé déclencherait immédiatement un autre DONE.
        assert!(
            tokio::time::timeout(Duration::from_millis(150), io.fill_buf())
                .await
                .is_err()
        );
        Ok::<(), Error>(())
    });
    let opened = request(&router, Method::POST, URL, None, credentials(ALICE)).await;
    assert_eq!(opened.status, StatusCode::OK);
    session
        .send((
            opened.body["account_id"].as_i64().unwrap(),
            cookie_pair(&opened).to_owned(),
        ))
        .unwrap();
    peer.await??;
    Ok(())
}
