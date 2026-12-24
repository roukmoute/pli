use super::*;
use crate::test_support::BOITES_DE_TEST;

async fn consulter(
    router: &Router,
    jeton: &Token,
    activite: &str,
    cible: &str,
) -> Result<(StatusCode, HeaderMap, Value), Error> {
    let reponse = router
        .clone()
        .oneshot(
            Request::get(URL)
                .header(COOKIE, format!("{COOKIE_NAME}={}", jeton.encode()))
                .header("x-pli-activite", activite)
                .header("x-pli-compte", cible)
                .body(Body::empty())?,
        )
        .await?;
    let (meta, corps) = reponse.into_parts();
    let donnees = serde_json::from_slice(&to_bytes(corps, 8192).await?)?;
    Ok((meta.status, meta.headers, donnees))
}

#[tokio::test]
async fn une_visite_prolonge_seulement_la_bonne_session_et_garde_son_mode() -> Result<(), Error> {
    let app = TestApp::new()?;
    app.db.writer()?.execute_batch(BOITES_DE_TEST)?;
    let router = routes(&app, true, config());
    let attributs = " Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=300";
    for (confiance, attendu) in [(false, None), (true, Some(attributs))] {
        let jeton = Token::generate()?;
        if confiance {
            store::ouvrir(
                &mut *app.db.writer()?,
                1,
                ALICE.into(),
                &jeton,
                None,
                300,
                true,
            )?;
        } else {
            store::open(&mut *app.db.writer()?, 1, ALICE.into(), &jeton, None, 300)?;
        }
        let ancienne: i64 = app.db.writer()?.query_row(
            "UPDATE sessions SET expires_at=unixepoch()+20
             WHERE token_hash=?1 RETURNING expires_at",
            [jeton.hash().as_ref()],
            |r| r.get(0),
        )?;
        let (statut, entetes, _) = consulter(&router, &jeton, "1", "2").await?;
        assert_eq!(statut, StatusCode::FORBIDDEN);
        assert!(!entetes.contains_key(SET_COOKIE));
        assert_eq!(store::prolonger(&app.db, &jeton, 2)?, None);
        let (statut, entetes, s) = consulter(&router, &jeton, "0", "1").await?;
        assert_eq!(statut, StatusCode::OK);
        assert_eq!(s["expires_at"], ancienne);
        assert!(!entetes.contains_key(SET_COOKIE));
        let passif = request(
            &router,
            Method::GET,
            URL,
            Some(&format!("{COOKIE_NAME}={}", jeton.encode())),
            Value::Null,
        )
        .await;
        assert_eq!(passif.body["expires_at"], ancienne);
        let horloge = || {
            app.db
                .reader()
                .unwrap()
                .query_row("SELECT unixepoch()+300", [], |r| r.get::<_, i64>(0))
        };
        let avant = horloge()?;
        let (statut, entetes, s) = consulter(&router, &jeton, "1", "1").await?;
        assert_eq!(statut, StatusCode::OK);
        let fin = s["expires_at"].as_i64().unwrap();
        assert!((avant..=horloge()?).contains(&fin));
        assert_eq!(entetes["x-pli-cache"], format!("1.1.0.{fin}"));
        let attendu = attendu.map(|fin| format!("{COOKIE_NAME}={};{fin}", jeton.encode()));
        assert_eq!(
            entetes.get(SET_COOKIE).map(|h| h.to_str().unwrap()),
            attendu.as_deref()
        );
        let (_, entetes, suivante) = consulter(&router, &jeton, "1", "1").await?;
        assert_eq!(suivante, s);
        assert!(!entetes.contains_key(SET_COOKIE));
        store::revoke(&*app.db.writer()?, &jeton)?;
        assert_eq!(
            consulter(&router, &jeton, "1", "1").await?.0,
            StatusCode::UNAUTHORIZED
        );
        let restantes: i64 =
            app.db
                .reader()?
                .query_row("SELECT count(*) FROM session_activity", [], |r| r.get(0))?;
        assert_eq!(restantes, 0);
    }
    Ok(())
}

#[tokio::test]
async fn ni_session_ancienne_ni_session_expiree_ne_gagne_un_cookie_persistant() -> Result<(), Error>
{
    let app = TestApp::new()?;
    app.db.writer()?.execute_batch(BOITES_DE_TEST)?;
    let router = routes(&app, true, config());
    let jeton = Token::generate()?;
    app.db.writer()?.execute(
        "INSERT INTO sessions VALUES(?1,1,unixepoch()+20)",
        [jeton.hash().as_ref()],
    )?;
    let (statut, entetes, _) = consulter(&router, &jeton, "1", "1").await?;
    assert_eq!(statut, StatusCode::OK);
    assert!(!entetes.contains_key(SET_COOKIE));
    let autre = Token::generate()?;
    let compte = store::ouvrir(
        &mut *app.db.writer()?,
        1,
        ALICE.into(),
        &autre,
        None,
        300,
        true,
    )?;
    let id = compte.account_id;
    app.db
        .writer()?
        .execute("UPDATE sessions SET expires_at=unixepoch()+20", [])?;
    assert!(matches!(
        store::prolonger(&app.db, &autre, id)?,
        Some((_, Some(300)))
    ));
    app.db
        .writer()?
        .execute("UPDATE sessions SET expires_at=unixepoch()", [])?;
    assert_eq!(store::prolonger(&app.db, &autre, id)?, None);
    let (statut, entetes, _) = consulter(&router, &autre, "1", "1").await?;
    assert_eq!(statut, StatusCode::UNAUTHORIZED);
    assert!(!entetes.contains_key(SET_COOKIE));
    Ok(())
}
