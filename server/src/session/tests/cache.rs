use super::*;
use crate::test_support::BOITES_DE_TEST;
use axum::{middleware, response::Html};

#[tokio::test]
async fn le_document_et_la_session_confirment_le_meme_proprietaire_et_la_revision_de_tri()
-> Result<(), Error> {
    let app = TestApp::new()?;
    app.db.writer()?.execute_batch(BOITES_DE_TEST)?;
    let token = Token::generate()?;
    let compte = store::open(
        &mut *app.db.writer()?,
        1,
        ALICE.to_owned(),
        &token,
        None,
        200,
    )?;
    let fin = compte.expires_at;
    let connexion = current(compte).await;
    assert_eq!(connexion.headers()["x-pli-cache"], format!("1.1.0.{fin}"));
    let cle = format!("{COOKIE_NAME}={}", token.encode());
    let page = Router::new()
        .fallback(async || Html("Pli"))
        .layer(middleware::from_fn_with_state(
            app.db.clone(),
            crate::http::contexte_navigation,
        ));
    let test = |revision| {
        let page = page.clone();
        let cle = cle.clone();
        let api = app.router();
        async move {
            let attendu = format!("1.1.{revision}.{fin}");
            for (route, chemin, header, valeur) in [
                (
                    page,
                    "/reception",
                    "server-timing",
                    format!("pli;desc=\"{attendu}\""),
                ),
                (api, URL, "x-pli-cache", attendu),
            ] {
                let reponse = route
                    .oneshot(
                        Request::get(chemin)
                            .header(COOKIE, &cle)
                            .body(Body::empty())?,
                    )
                    .await?;
                assert_eq!(reponse.headers()[header], valeur);
                if chemin == "/reception" {
                    assert_eq!(reponse.headers()[CACHE_CONTROL], "private, no-store");
                    assert_eq!(reponse.headers()["vary"], "Cookie");
                }
            }
            Ok::<_, Error>(())
        }
    };
    test(0).await?;
    for (sql, revision) in [
        (
            "INSERT INTO sender_decisions(account_id,address,state) VALUES(2,'a@recette.test','refuse')",
            0,
        ),
        (
            "INSERT INTO sender_decisions(account_id,address) VALUES(1,'a@recette.test')",
            0,
        ),
        (
            "UPDATE sender_decisions SET state='accepte' WHERE account_id=1",
            1,
        ),
        (
            "UPDATE sender_decisions SET destination='flux' WHERE account_id=1",
            2,
        ),
        (
            "UPDATE sender_decisions SET destination='flux' WHERE account_id=1",
            2,
        ),
        ("DELETE FROM sender_decisions WHERE account_id=1", 3),
        (
            "INSERT INTO sender_decisions(account_id,address,state) VALUES(1,'b@recette.test','refuse')",
            4,
        ),
    ] {
        app.db.writer()?.execute(sql, [])?;
        test(revision).await?;
    }
    store::revoke(&*app.db.writer()?, &token)?;
    let reponse = page
        .oneshot(
            Request::get("/reception")
                .header(COOKIE, cle)
                .body(Body::empty())?,
        )
        .await?;
    assert_eq!(reponse.headers()["server-timing"], "pli;desc=\"\"");
    Ok(())
}

#[tokio::test]
async fn le_document_d_un_onglet_confirme_sa_propre_boite_liee() -> Result<(), Error> {
    let app = TestApp::new()?;
    app.db.writer()?.execute_batch(BOITES_DE_TEST)?;
    let token = Token::generate()?;
    let fin = store::open(
        &mut *app.db.writer()?,
        1,
        ALICE.to_string(),
        &token,
        None,
        200,
    )?
    .expires_at;
    let cle = format!("{COOKIE_NAME}={}", token.encode());
    let page = Router::new()
        .fallback(async || Html("Pli"))
        .layer(middleware::from_fn_with_state(
            app.db.clone(),
            crate::http::contexte_navigation,
        ));
    for (chemin, attendu) in [
        ("/reception?boite=2", String::new()),
        ("/reception?boite=1", format!("1.1.0.{fin}")),
    ] {
        let reponse = page
            .clone()
            .oneshot(
                Request::get(chemin)
                    .header(COOKIE, &cle)
                    .body(Body::empty())?,
            )
            .await?;
        assert_eq!(
            reponse.headers()["server-timing"],
            format!("pli;desc=\"{attendu}\"")
        );
    }
    assert!(super::super::comptes::rattacher_independante(
        &*app.db.writer()?,
        2,
        2,
        1
    )?);
    super::super::comptes::choisir(&mut *app.db.writer()?, &token, 2)?;
    for (chemin, id) in [
        ("/reception", 2),
        ("/reception?boite=1", 1),
        ("/reception?boite=2", 2),
    ] {
        let reponse = page
            .clone()
            .oneshot(
                Request::get(chemin)
                    .header(COOKIE, &cle)
                    .body(Body::empty())?,
            )
            .await?;
        assert_eq!(
            reponse.headers()["server-timing"],
            format!("pli;desc=\"1.{id}.0.{fin}\"")
        );
    }
    Ok(())
}
