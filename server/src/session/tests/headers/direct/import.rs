use super::*;

#[tokio::test]
async fn un_import_suspendu_releve_aussi_les_arrivees_sans_annonce_idle() -> Result<(), Error> {
    let app = TestApp::new()?;
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    add_profile(&app, listener.local_addr()?.port(), true)?;
    let db = app.db.clone();
    let peer = tokio::spawn(async move {
        let (reprendre, reprise) = tokio::sync::oneshot::channel::<()>();
        let socket = listener.accept().await?.0;
        let historique = tokio::spawn(async move {
            let mut io = BufReader::new(tls_acceptor().accept(socket).await?);
            io.write_all(b"* OK historique\r\n").await?;
            let mut initial = liste_idle(2, "");
            initial.extend([examine(2), ok("UID SEARCH UID 1:1", "* SEARCH 1\r\n")]);
            for (c, r) in initial {
                echanger(&mut io, &c, &r).await?;
            }
            // Le lot de l’UID 1 reste suspendu sur sa propre connexion.
            reprise.await?;
            for (c, r) in batch(&[1], 1)
                .into_iter()
                .chain([ok("LOGOUT", "* BYE fin\r\n")])
            {
                echanger(&mut io, &c, &r).await?;
            }
            // Attendre que le client ait consommé LOGOUT avant d’avancer son horloge.
            let _ = tokio::time::timeout(Duration::from_secs(3), io.fill_buf()).await?;
            Ok::<(), Error>(())
        });
        // La veille ouvre sa propre connexion : sans elle, le test échoue au lieu d’attendre.
        let veille = tokio::time::timeout(ATTENTE_MAX, listener.accept())
            .await??
            .0;
        let mut io = BufReader::new(tls_acceptor().accept(veille).await?);
        io.write_all(b"* OK surveillance\r\n").await?;
        for (c, r) in login_dialog("OK prêt").into_iter().chain([examine(2)]) {
            echanger(&mut io, &c, &r).await?;
        }
        let tag = echanger(&mut io, "IDLE", "+ en veille\r\n").await?;
        assert!(
            tokio::time::timeout(Duration::from_millis(100), io.fill_buf())
                .await
                .is_err()
        );
        // Le serveur accepte l’UID 2 sans émettre EXISTS.
        next_poll().await;
        terminer_veille(&mut io, &tag).await?;
        let mut suite = vec![examine(3), ok("UID SEARCH UID 2:2", "* SEARCH 2\r\n")];
        suite.extend(batch(&[2], 2));
        suite.push(examine(3));
        for (c, r) in suite {
            echanger(&mut io, &c, &r).await?;
        }
        echanger(&mut io, "IDLE", "+ en veille\r\n").await?;
        let uids: String =
            db.reader()?
                .query_row("SELECT group_concat(uid) FROM messages", [], |r| r.get(0))?;
        assert_eq!(uids, "2");
        reprendre.send(()).unwrap();
        historique.await??;
        // Quand l’historique est terminé, la veille reste ouverte sans sondages courts.
        next_poll().await;
        assert!(
            tokio::time::timeout(Duration::from_millis(150), io.fill_buf())
                .await
                .is_err()
        );
        Ok::<(), Error>(())
    });
    let router = routes(&app, true, config());
    let logged = request(&router, Method::POST, URL, None, credentials(ALICE)).await;
    assert_eq!(logged.status, StatusCode::OK);
    peer.await??;
    let uids: String = app.db.reader()?.query_row(
        "SELECT group_concat(uid, ',' ORDER BY uid) FROM messages",
        [],
        |r| r.get(0),
    )?;
    assert_eq!(uids, "1,2");
    Ok(())
}
