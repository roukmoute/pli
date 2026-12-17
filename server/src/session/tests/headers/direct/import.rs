use super::*;
use tokio::io::AsyncReadExt;

// Ouvre la connexion de l’historique jusqu’à son lot de l’UID 1, qui reste suspendu.
async fn historique(
    socket: tokio::net::TcpStream,
) -> Result<BufReader<impl tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin>, Error> {
    let mut io = BufReader::new(tls_acceptor().accept(socket).await?);
    io.write_all(b"* OK historique\r\n").await?;
    let mut initial = liste_idle(2, "");
    initial.extend([examine(2), ok("UID SEARCH UID 1:1", "* SEARCH 1\r\n")]);
    for (c, r) in initial {
        echanger(&mut io, &c, &r).await?;
    }
    Ok(io)
}

// L’historique livre son lot quand `reprise` le libère, puis se déconnecte.
fn historique_suspendu(
    socket: tokio::net::TcpStream,
    reprise: tokio::sync::oneshot::Receiver<()>,
) -> tokio::task::JoinHandle<Result<(), Error>> {
    tokio::spawn(async move {
        let mut io = historique(socket).await?;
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
    })
}

// Veille que la messagerie coupe sur DONE, sans réponse étiquetée, après lui avoir annoncé
// une arrivée : GreenMail le fait quand une livraison croise la fin d’IDLE.
async fn veille_coupee(listener: &TcpListener) -> Result<(), Error> {
    veille_rompue(listener, None).await
}

// Après DONE, la messagerie ferme la veille, ou lui écrit `reponse` puis attend que le client
// la quitte.
async fn veille_rompue(listener: &TcpListener, reponse: Option<&str>) -> Result<(), Error> {
    let veille = tokio::time::timeout(ATTENTE_MAX, listener.accept())
        .await??
        .0;
    let mut io = BufReader::new(tls_acceptor().accept(veille).await?);
    io.write_all(b"* OK surveillance\r\n").await?;
    for (c, r) in login_dialog("OK prêt").into_iter().chain([examine(2)]) {
        echanger(&mut io, &c, &r).await?;
    }
    echanger(&mut io, "IDLE", "+ en veille\r\n* 3 EXISTS\r\n").await?;
    let mut fin = String::new();
    tokio::time::timeout(Duration::from_secs(4), io.read_line(&mut fin)).await??;
    assert_eq!(fin, "DONE\r\n");
    if let Some(reponse) = reponse {
        io.write_all(reponse.as_bytes()).await?;
        io.flush().await?;
        let mut reste = Vec::new();
        let _ = tokio::time::timeout(ATTENTE_MAX, io.read_to_end(&mut reste)).await?;
    }
    Ok(())
}

#[tokio::test]
async fn un_import_suspendu_releve_aussi_les_arrivees_sans_annonce_idle() -> Result<(), Error> {
    let app = TestApp::new()?;
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    add_profile(&app, listener.local_addr()?.port(), true)?;
    let db = app.db.clone();
    let peer = tokio::spawn(async move {
        let (reprendre, reprise) = tokio::sync::oneshot::channel::<()>();
        let historique = historique_suspendu(listener.accept().await?.0, reprise);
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

#[tokio::test]
async fn une_veille_coupee_se_rouvre_sans_arreter_l_import_suspendu() -> Result<(), Error> {
    une_veille_rompue_se_rouvre(None).await
}

#[tokio::test]
async fn une_veille_brouillee_se_rouvre_sans_arreter_l_import_suspendu() -> Result<(), Error> {
    // GreenMail mêle parfois la fin d’IDLE et une arrivée écrites au même instant.
    une_veille_rompue_se_rouvre(Some("*A0003  4 EXISTS\r\nOK IDLE completed.\r\n")).await
}

async fn une_veille_rompue_se_rouvre(reponse: Option<&'static str>) -> Result<(), Error> {
    let app = TestApp::new()?;
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    add_profile(&app, listener.local_addr()?.port(), true)?;
    let db = app.db.clone();
    let peer = tokio::spawn(async move {
        let (reprendre, reprise) = tokio::sync::oneshot::channel::<()>();
        let historique = historique_suspendu(listener.accept().await?.0, reprise);
        veille_rompue(&listener, reponse).await?;
        // Une nouvelle veille relève l’arrivée pendant que le lot reste suspendu.
        let veille = tokio::time::timeout(ATTENTE_MAX, listener.accept())
            .await??
            .0;
        let mut io = BufReader::new(tls_acceptor().accept(veille).await?);
        io.write_all(b"* OK surveillance\r\n").await?;
        let mut suite = login_dialog("OK prêt");
        suite.extend([examine(3), ok("UID SEARCH UID 2:2", "* SEARCH 2\r\n")]);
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

#[tokio::test]
async fn deux_coupures_rapprochees_de_la_veille_font_reprendre_l_import_plus_tard()
-> Result<(), Error> {
    let app = TestApp::new()?;
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    add_profile(&app, listener.local_addr()?.port(), true)?;
    let peer = tokio::spawn(async move {
        let mut io = historique(listener.accept().await?.0).await?;
        veille_coupee(&listener).await?;
        veille_coupee(&listener).await?;
        // La seconde coupure arrête l’import : sa connexion se ferme, et aucune veille
        // ne se rouvre avant la reprise de la synchronisation entière.
        let mut reste = Vec::new();
        let _ = tokio::time::timeout(ATTENTE_MAX, io.read_to_end(&mut reste)).await?;
        assert!(
            tokio::time::timeout(Duration::from_millis(300), listener.accept())
                .await
                .is_err()
        );
        Ok::<(), Error>(())
    });
    let router = routes(&app, true, config());
    let logged = request(&router, Method::POST, URL, None, credentials(ALICE)).await;
    assert_eq!(logged.status, StatusCode::OK);
    peer.await??;
    Ok(())
}
