use super::*;
use futures_util::StreamExt;

mod import;
mod visites;

fn liste_idle(prochain: u32, dossiers: &str) -> Dialogue {
    let mut liste = list_dialog(13, prochain, false, dossiers);
    let capacites = liste
        .iter_mut()
        .find(|(commande, _)| commande == "CAPABILITY")
        .unwrap();
    *capacites = ok("CAPABILITY", "* CAPABILITY IMAP4rev1 iDlE\r\n");
    liste
}

// Lit une commande IMAP étiquetée du client et lui envoie la réponse prévue.
async fn echanger<T>(io: &mut BufReader<T>, commande: &str, reponse: &str) -> Result<String, Error>
where
    T: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    let mut ligne = String::new();
    io.read_line(&mut ligne).await?;
    let (tag, recu) = ligne
        .trim_end()
        .split_once(' ')
        .ok_or("Commande IMAP absente.")?;
    assert_eq!(recu, commande);
    io.write_all(reponse.replace("{tag}", tag).as_bytes())
        .await?;
    io.flush().await?;
    Ok(tag.to_owned())
}

async fn terminer_veille<T>(io: &mut BufReader<T>, tag: &str) -> Result<(), Error>
where
    T: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    let mut fin = String::new();
    tokio::time::timeout(Duration::from_secs(4), io.read_line(&mut fin)).await??;
    assert_eq!(fin, "DONE\r\n");
    io.write_all(format!("{tag} OK terminé\r\n").as_bytes())
        .await?;
    io.flush().await?;
    Ok(())
}

#[tokio::test]
async fn trois_clients_sse_recoivent_le_meme_courrier_avec_une_seule_veille_idle()
-> Result<(), Error> {
    let app = TestApp::new()?;
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    add_profile(&app, listener.local_addr()?.port(), true)?;
    let (pret, debut) = tokio::sync::oneshot::channel();
    let (ouvrir, ouverte) = tokio::sync::oneshot::channel();
    let peer = tokio::spawn(async move {
        let mut initial = liste_idle(1, "");
        initial.push(ok("LOGOUT", "* BYE fin\r\n"));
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
        let tag = echanger(&mut io, "IDLE", "+ idling\r\n").await?;
        let _ = pret.send(());
        ouverte.await?;
        assert!(
            tokio::time::timeout(Duration::from_millis(50), listener.accept())
                .await
                .is_err()
        );
        io.write_all(b"* 1 EXISTS\r\n").await?;
        io.flush().await?;
        terminer_veille(&mut io, &tag).await?;
        let mut suite = vec![examine(2), ok("UID SEARCH UID 1:1", "* SEARCH 1\r\n")];
        suite.extend(batch(&[1], 1));
        // Le second courrier arrive pendant le relevé du premier, sans un second EXISTS.
        suite.extend([examine(3), ok("UID SEARCH UID 2:2", "* SEARCH 2\r\n")]);
        suite.extend(batch(&[2], 2));
        suite.push(examine(3));
        for (c, r) in suite {
            echanger(&mut io, &c, &r).await?;
        }
        let tag = echanger(&mut io, "IDLE", "+ idling\r\n").await?;
        io.write_all(b"* 1 FETCH (FLAGS (\\Seen))\r\n").await?;
        io.flush().await?;
        terminer_veille(&mut io, &tag).await?;
        let drapeaux = |second: &str| {
            ok(
                "UID FETCH 1,2 (UID FLAGS)",
                &format!(
                    "* 1 FETCH (UID 1 FLAGS (\\Seen))\r\n* 2 FETCH (UID 2 FLAGS ({second}))\r\n"
                ),
            )
        };
        for (c, r) in [examine(3), drapeaux("")] {
            echanger(&mut io, &c, &r).await?;
        }
        // Une autre session change le second courrier pendant l’entrée en IDLE.
        let tag = echanger(
            &mut io,
            "IDLE",
            "* 2 EXISTS\r\n* 2 FETCH (FLAGS (\\Seen))\r\n* 2 EXISTS\r\n+ idling\r\n",
        )
        .await?;
        terminer_veille(&mut io, &tag).await?;
        for (c, r) in [examine(3), drapeaux(r"\Seen")] {
            echanger(&mut io, &c, &r).await?;
        }
        // EXISTS réveille la session. Le FETCH suivant arrive avant la confirmation de DONE.
        let tag = echanger(&mut io, "IDLE", "+ idling\r\n").await?;
        io.write_all(b"* 2 EXISTS\r\n* 2 FETCH (FLAGS (\\Flagged))\r\n")
            .await?;
        io.flush().await?;
        terminer_veille(&mut io, &tag).await?;
        for (c, r) in [examine(3), drapeaux(r"\Flagged")] {
            echanger(&mut io, &c, &r).await?;
        }
        echanger(&mut io, "IDLE", "+ idling\r\n").await?;
        Ok::<(), Error>(())
    });
    let router = routes(&app, true, config());
    let logged = request(&router, Method::POST, URL, None, credentials(ALICE)).await;
    assert_eq!(logged.status, StatusCode::OK);
    tokio::time::timeout(Duration::from_secs(3), debut).await??;
    let connecter = || async {
        let reponse = router
            .clone()
            .oneshot(
                Request::get("/api/v1/events")
                    .header(COOKIE, cookie_pair(&logged))
                    .body(Body::empty())?,
            )
            .await?;
        let mut trames = reponse.into_body().into_data_stream();
        let debut = tokio::time::timeout(Duration::from_secs(3), trames.next())
            .await?
            .ok_or("Le flux SSE est fermé.")??;
        assert!(std::str::from_utf8(&debut)?.contains("event: revision"));
        Ok::<_, Error>(trames)
    };
    let (premier, deuxieme, troisieme) = tokio::try_join!(connecter(), connecter(), connecter())?;
    ouvrir.send(()).unwrap();
    for mut flux in [premier, deuxieme, troisieme] {
        tokio::time::timeout(Duration::from_secs(4), async {
            while let Some(t) = flux.next().await {
                if std::str::from_utf8(&t?)?.contains("\"tri\"") {
                    return Ok::<(), Error>(());
                }
            }
            Err("Flux interrompu.".into())
        })
        .await??;
    }
    peer.await??;
    assert_eq!(
        app.db
            .reader()?
            .query_row("SELECT count(*) FROM messages", [], |r| r.get::<_, i64>(0))?,
        2
    );
    assert_eq!(
        app.db.reader()?.query_row(
            "SELECT count(*) FROM messages WHERE (uid=1 AND flags=?1) OR (uid=2 AND flags=?2)",
            [
                serde_json::json!([r"\Seen"]).to_string(),
                serde_json::json!([r"\Flagged"]).to_string()
            ],
            |r| r.get::<_, i64>(0)
        )?,
        2
    );
    Ok(())
}
