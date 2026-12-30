use super::*;
use crate::test_support::BOITES_DE_TEST;
use rusqlite::OptionalExtension;

fn preparer(app: &TestApp) -> Result<(), Error> {
    let db = app.db.writer()?;
    db.execute_batch(BOITES_DE_TEST)?;
    db.execute(
        "UPDATE server_profiles SET domains=json_array('recette.test')",
        [],
    )?;
    Ok(())
}

fn connecter(app: &TestApp, id: i64) -> Result<(Token, String), Error> {
    let token = Token::generate()?;
    store::open(
        &mut *app.db.writer()?,
        id,
        ALICE.to_string(),
        &token,
        None,
        300,
    )?;
    let cookie = format!("{COOKIE_NAME}={}", token.encode());
    Ok((token, cookie))
}
fn attacher(app: &TestApp, id: &Token, adresse: &str) -> Result<Option<(i64, bool)>, Error> {
    let boite = Mailbox::parse(adresse).unwrap();
    let profil = admin::for_domain(&*app.db.reader()?, &boite.domain)?.unwrap();
    store::attacher(
        &mut *app.db.writer()?,
        &boite,
        &profil,
        b"secret chiffre",
        Some(id),
    )
}
const BOB: &str = "bob@recette.test";
const VERIFICATION: &str = "/api/v1/accounts/verification";

#[tokio::test]
async fn verifier_la_seconde_boite_ne_la_rattache_pas() -> Result<(), Error> {
    let app = TestApp::new()?;
    preparer(&app)?;
    let (_, cookie) = connecter(&app, 1)?;
    let router = routes(&app, true, config());
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    app.db.writer()?.execute(
        "UPDATE server_profiles SET imap_port=?1",
        [listener.local_addr()?.port()],
    )?;
    let login = format!("LOGIN \"{BOB}\" \"{PASS}\"");
    let peer = imap_peer(
        listener,
        vec![
            vec![(login.clone(), "{tag} NO denied\r\n".into())],
            vec![
                folders::ok(&login, ""),
                folders::ok("LOGOUT", "* BYE fin\r\n"),
            ],
        ],
    );
    let verifier = |session| {
        request(
            &router,
            Method::POST,
            VERIFICATION,
            session,
            credentials(" bob@RECETTE.TEST "),
        )
    };
    assert_error(
        verifier(None).await,
        StatusCode::UNAUTHORIZED,
        "session_expiree",
    );
    assert_error(
        verifier(Some(&cookie)).await,
        StatusCode::UNPROCESSABLE_ENTITY,
        "identifiants_invalides",
    );
    let resultat = verifier(Some(&cookie)).await;
    assert_eq!(resultat.status, StatusCode::OK);
    assert_eq!(resultat.body, json!({"adresse": BOB}));
    assert!(resultat.cookie.is_none());
    peer.await?;
    let session = request(&router, Method::GET, URL, Some(&cookie), Value::Null).await;
    assert_eq!(session.body["account_id"], 1);
    let liste = request(
        &router,
        Method::GET,
        "/api/v1/accounts",
        Some(&cookie),
        Value::Null,
    )
    .await;
    assert_eq!(liste.body["boites"], json!([{"id":1,"adresse":ALICE}]));
    let secret: Vec<u8> = app.db.reader()?.query_row(
        "SELECT encrypted_secret FROM accounts WHERE id=2",
        [],
        |r| r.get(0),
    )?;
    assert!(secret.is_empty());
    Ok(())
}

/// Période de recyclage du Flux de la boîte, ou rien quand il ne se recycle pas.
fn recyclage_du_flux(app: &TestApp, id: i64) -> Result<Option<i64>, Error> {
    Ok(app
        .db
        .reader()?
        .query_row(
            "SELECT days FROM recycling_rules WHERE account_id=?1 AND kind='flux'",
            [id],
            |r| r.get(0),
        )
        .optional()?)
}

#[test]
fn une_boite_neuve_recycle_son_flux_apres_quatre_vingt_dix_jours() -> Result<(), Error> {
    let app = TestApp::new()?;
    preparer(&app)?;
    let (alice, _) = connecter(&app, 1)?;
    // Créée par son premier rattachement, la boîte recycle son Flux comme chez HEY.
    let (carol, _) = attacher(&app, &alice, "carol@recette.test")?.unwrap();
    assert_eq!(recyclage_du_flux(&app, carol)?, Some(90));
    // « Ne pas recycler » retire la règle ; une nouvelle connexion ne la rend pas.
    app.db.writer()?.execute(
        "DELETE FROM recycling_rules WHERE account_id=?1 AND kind='flux'",
        [carol],
    )?;
    assert_eq!(
        attacher(&app, &alice, "carol@recette.test")?.map(|(id, _)| id),
        Some(carol)
    );
    assert_eq!(recyclage_du_flux(&app, carol)?, None);
    // Une boîte déjà là avant ce défaut ne le reçoit pas à sa connexion.
    assert_eq!(attacher(&app, &alice, BOB)?, Some((2, true)));
    assert_eq!(recyclage_du_flux(&app, 2)?, None);
    Ok(())
}

#[tokio::test]
async fn les_noms_et_couleurs_restent_dans_les_boites_autorisees() -> Result<(), Error> {
    let app = TestApp::new()?;
    preparer(&app)?;
    let (alice, ca) = connecter(&app, 1)?;
    let (_, cb) = connecter(&app, 2)?;
    attacher(&app, &alice, BOB)?;
    app.db.writer()?.execute_batch(
        "UPDATE identities SET display_name='Alice Martin' WHERE account_id=1 AND is_default;
         INSERT INTO mailbox_labels VALUES(1,'Perso',3),(2,'Atelier',0);",
    )?;
    let routes = app.router();
    let comptes = |cookie| {
        request(
            &routes,
            Method::GET,
            "/api/v1/accounts",
            Some(cookie),
            Value::Null,
        )
    };
    let atelier = json!({"id":2,"adresse":BOB,"nom":"Atelier","libelle":"Atelier","couleur":0});
    assert_eq!(
        comptes(&ca).await.body["boites"],
        json!([{"id":1,"adresse":ALICE,"nom":"Alice Martin","libelle":"Perso","couleur":3},atelier])
    );
    assert_eq!(comptes(&cb).await.body["boites"], json!([atelier]));
    Ok(())
}

#[tokio::test]
async fn selectionne_la_boite_demandee_et_conserve_les_droits_de_la_connexion_initiale()
-> Result<(), Error> {
    let app = TestApp::new()?;
    let routes = app.router();
    preparer(&app)?;
    let (alice, ca) = connecter(&app, 1)?;
    let (bob, cb) = connecter(&app, 2)?;
    assert_eq!(attacher(&app, &alice, BOB)?, Some((2, true)));
    assert_eq!(attacher(&app, &alice, BOB)?, Some((2, true)));
    assert!(attacher(&app, &bob, "inactive@recette.test")?.is_none());
    let api = |m, path, c| request(&routes, m, path, Some(c), Value::Null);
    assert_eq!(
        api(Method::GET, "/api/v1/accounts", &ca).await.body,
        json!({"boites":[{"id":1,"adresse":ALICE},{"id":2,"adresse":BOB}],"gestion":true,"administrateur":true})
    );
    assert_eq!(
        api(Method::GET, "/api/v1/accounts", &cb).await.body,
        json!({"boites":[{"id":2,"adresse":BOB}],"gestion":false})
    );
    assert_error(
        api(Method::GET, "/api/v1/folders", &ca).await,
        StatusCode::BAD_REQUEST,
        "compte_requis",
    );
    assert_eq!(
        api(Method::PUT, "/api/v1/accounts/2/active", &ca)
            .await
            .body["address"],
        BOB
    );
    assert_eq!(api(Method::GET, URL, &ca).await.body["account_id"], 2);
    assert_eq!(
        api(Method::GET, "/api/v1/session?compte=1", &ca).await.body["account_id"],
        1
    );
    assert_eq!(
        api(Method::GET, "/api/v1/folders?compte=1", &ca)
            .await
            .status,
        StatusCode::OK
    );
    for (method, path) in [
        (Method::PUT, "/api/v1/accounts/1/active"),
        (Method::DELETE, "/api/v1/accounts/1"),
        (Method::GET, "/api/v1/folders?compte=1"),
        (Method::POST, "/api/v1/accounts"),
        (Method::POST, VERIFICATION),
    ] {
        assert_error(
            api(method, path, &cb).await,
            StatusCode::FORBIDDEN,
            "compte_incorrect",
        );
    }
    assert_eq!(
        api(Method::GET, "/api/v1/folders", &cb).await.status,
        StatusCode::OK
    );
    for (url, headers, status) in [
        ("/api/v1/folders", vec!["1"], StatusCode::OK),
        ("/api/v1/folders?compte=2", vec!["2"], StatusCode::OK),
        (
            "/api/v1/folders?compte=2",
            vec!["1"],
            StatusCode::BAD_REQUEST,
        ),
        ("/api/v1/folders", vec!["1", "2"], StatusCode::BAD_REQUEST),
        ("/api/v1/folders", vec!["non"], StatusCode::BAD_REQUEST),
        (
            "/api/v1/folders?compte=abc",
            vec![],
            StatusCode::BAD_REQUEST,
        ),
        ("/api/v1/folders", vec!["3"], StatusCode::FORBIDDEN),
    ] {
        let mut req = Request::get(url).header(COOKIE, &ca);
        for v in headers {
            req = req.header("x-pli-compte", v)
        }
        assert_eq!(
            routes
                .clone()
                .oneshot(req.body(Body::empty())?)
                .await?
                .status(),
            status
        );
    }
    let inconnue = format!("{COOKIE_NAME}={}", Token::generate()?.encode());
    assert_error(
        api(Method::GET, "/api/v1/session?compte=1", &inconnue).await,
        StatusCode::UNAUTHORIZED,
        "session_expiree",
    );
    let (carol, _) = connecter(&app, 2)?;
    assert!(attacher(&app, &carol, "autre@recette.test")?.is_none());
    assert_eq!(
        attacher(&app, &alice, "nouvelle@recette.test")?,
        Some((3, false))
    );
    assert_eq!(attacher(&app, &alice, ALICE)?, Some((1, true)));
    let compte = store::current(&*app.db.reader()?, &alice, None)?.unwrap();
    assert_eq!(compte.account_id, 2);
    Ok(())
}

#[tokio::test]
async fn retire_la_boite_active_puis_la_principale_et_ne_recycle_pas_un_identifiant()
-> Result<(), Error> {
    let app = TestApp::new()?;
    let routes = app.router();
    preparer(&app)?;
    let (alice, cookie) = connecter(&app, 1)?;
    let (_, cookie_bob) = connecter(&app, 2)?;
    attacher(&app, &alice, BOB)?;
    attacher(&app, &alice, "carol@recette.test")?;
    for id in [1, 2, 3] {
        let dossier = app.db.fichiers().join(id.to_string());
        std::fs::create_dir_all(&dossier)?;
        std::fs::write(dossier.join("jointe"), b"recette")?;
    }
    let api = |m, path| request(&routes, m, path, Some(&cookie), Value::Null);
    assert_error(
        api(Method::DELETE, "/api/v1/accounts/9").await,
        StatusCode::FORBIDDEN,
        "compte_incorrect",
    );
    assert_eq!(
        api(Method::PUT, "/api/v1/accounts/2/active").await.body["account_id"],
        2
    );
    assert_eq!(
        api(Method::DELETE, "/api/v1/accounts/2").await.body["account_id"],
        1
    );
    assert!(!app.db.fichiers().join("2").exists());
    assert!(app.db.fichiers().join("1/jointe").exists());
    assert_error(
        request(&routes, Method::GET, URL, Some(&cookie_bob), Value::Null).await,
        StatusCode::UNAUTHORIZED,
        "session_expiree",
    );
    let (_, secondaire) = connecter(&app, 3)?;
    assert_eq!(
        api(Method::DELETE, "/api/v1/accounts/1").await.body["account_id"],
        3
    );
    assert!(!app.db.fichiers().join("1").exists());
    assert!(app.db.fichiers().join("3/jointe").exists());
    assert_eq!(
        request(
            &routes,
            Method::GET,
            "/api/v1/accounts",
            Some(&secondaire),
            Value::Null
        )
        .await
        .body["gestion"],
        false
    );
    assert_eq!(attacher(&app, &alice, BOB)?, Some((4, false)));
    assert_eq!(
        api(Method::DELETE, "/api/v1/accounts/4").await.body["account_id"],
        3
    );
    assert_eq!(attacher(&app, &alice, BOB)?, Some((5, false)));
    assert_eq!(
        api(Method::DELETE, "/api/v1/accounts/3").await.body["account_id"],
        5
    );
    assert_eq!(
        api(Method::GET, "/api/v1/accounts").await.body["gestion"],
        true
    );
    let ferme = api(Method::DELETE, "/api/v1/accounts/5").await;
    assert_eq!(ferme.status, StatusCode::NO_CONTENT);
    assert!(ferme.cookie.unwrap().contains("Max-Age=0"));
    assert_error(
        api(Method::GET, URL).await,
        StatusCode::UNAUTHORIZED,
        "session_expiree",
    );
    let db = app.db.reader()?;
    for table in [
        "users",
        "accounts",
        "sessions",
        "removed_mailbox_files",
        "mailbox_owners",
    ] {
        assert_eq!(
            db.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r
                .get::<_, i64>(0))?,
            0
        );
    }
    Ok(())
}

#[tokio::test]
async fn reprend_un_nettoyage_interrompu_et_refuse_de_deplacer_un_groupe() -> Result<(), Error> {
    let app = TestApp::new()?;
    preparer(&app)?;
    let (alice, _) = connecter(&app, 1)?;
    let (bob, _) = connecter(&app, 2)?;
    assert_eq!(
        attacher(&app, &bob, "carol@recette.test")?,
        Some((3, false))
    );
    assert!(attacher(&app, &alice, BOB)?.is_none());
    assert!(attacher(&app, &alice, "carol@recette.test")?.is_none());
    assert!(attacher(&app, &Token::generate()?, "neuve@recette.test")?.is_none());
    let chemin = app.db.fichiers().join("97");
    std::fs::create_dir_all(&chemin)?;
    std::fs::write(chemin.join("piece"), b"test")?;
    app.db
        .writer()?
        .execute("INSERT INTO removed_mailbox_files VALUES(97)", [])?;
    let db = app.reopen()?;
    let _routes = db.router();
    assert!(!chemin.exists());
    assert_eq!(
        db.db
            .reader()?
            .query_row("SELECT count(*) FROM removed_mailbox_files", [], |r| r
                .get::<_, i64>(0))?,
        0
    );
    Ok(())
}

#[tokio::test]
async fn une_panne_de_disque_laisse_les_autres_boites_disponibles() -> Result<(), Error> {
    let app = TestApp::new()?;
    let racine = app.db.fichiers();
    std::fs::write(racine, b"disque indisponible")?;
    app.db
        .writer()?
        .execute("INSERT INTO removed_mailbox_files VALUES(88)", [])?;
    let routes = app.router();
    assert_eq!(
        request(&routes, Method::GET, "/api/v1/health", None, Value::Null)
            .await
            .status,
        StatusCode::OK
    );
    let recus = || -> Result<i64, Error> {
        Ok(app
            .db
            .reader()?
            .query_row("SELECT count(*) FROM removed_mailbox_files", [], |r| {
                r.get(0)
            })?)
    };
    assert_eq!(recus()?, 1);
    std::fs::remove_file(racine)?;
    let dossier = racine.join("88");
    std::fs::create_dir_all(&dossier)?;
    comptes::reprendre_purge(&app.db);
    assert_eq!(recus()?, 0);
    assert!(!dossier.exists());
    Ok(())
}
