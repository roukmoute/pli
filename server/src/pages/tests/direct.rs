use super::*;
use futures_util::StreamExt;
use std::time::Duration;

fn revision(db: &Connection, id: i64) -> rusqlite::Result<i64> {
    db.query_row(
        "SELECT revision FROM account_revisions WHERE account_id=?1",
        [id],
        |r| r.get(0),
    )
}

#[test]
fn seules_les_revisions_modifiees_reveillent_le_flux_une_fois_par_compte() -> Result<(), Error> {
    use tokio::sync::broadcast::error::TryRecvError;
    let app = boite()?;
    let mut flux = app.db.revisions();
    app.db
        .writer()?
        .execute("UPDATE sessions SET expires_at=expires_at+60", [])?;
    assert!(matches!(flux.try_recv(), Err(TryRecvError::Empty)));
    {
        let db = app.db.writer()?;
        for compte in [2, 1, 1] {
            let modifiees = db.execute(
                "UPDATE account_revisions SET revision=revision+1 WHERE account_id=?1",
                [compte],
            )?;
            assert_eq!(modifiees, 1);
        }
        assert!(matches!(flux.try_recv(), Err(TryRecvError::Empty)));
    }
    let mut annonces = [flux.try_recv()?, flux.try_recv()?];
    annonces.sort_unstable();
    assert_eq!(annonces, [1, 2]);
    assert!(matches!(flux.try_recv(), Err(TryRecvError::Empty)));
    Ok(())
}

#[tokio::test]
async fn changements_prives_par_identifiant_et_compteurs_absolus() -> Result<(), Error> {
    let app = boite()?;
    let route = app.router();
    let avant = revision(&*app.db.reader()?, 1)?;
    let chemin = format!("/api/v1/changes?depuis={avant}&compte=1");
    assert_eq!(
        reponse(&route, &chemin, None).await?.0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        reponse(&route, &chemin, Some(2)).await?.0,
        StatusCode::FORBIDDEN
    );
    let vide = lire(&route, &chemin).await?;
    assert_eq!(vide["vues"], json!({}));
    {
        let db = app.db.writer()?;
        lettre(&db, 1, 1, "atelier", "noa@recette.test", json!([]))?;
        lettre(
            &db,
            3,
            1,
            "lettre-confidentielle",
            "bob@recette.test",
            json!([]),
        )?;
    }
    let arrivee = lire(&route, &chemin).await?;
    assert_eq!(arrivee["depuis"], avant);
    // Une arrivée change la liste. Le propriétaire n’a pris aucune décision de tri.
    assert_eq!(arrivee["revision_tri"], 0);
    assert_eq!(arrivee["compteurs"]["reception"], 1);
    assert_eq!(
        arrivee["vues"]["reception"]["modifies"],
        lire(&route, RECEPTION).await?["nouveaux"]
    );
    assert!(!arrivee.to_string().contains("confidentielle"));
    let r = arrivee["revision"].as_i64().unwrap();
    assert!(r > avant);
    app.db.writer()?.execute(
        "UPDATE messages SET flags=?1 WHERE folder_id=1",
        [json!([r"\Flagged"]).to_string()],
    )?;
    let etoile = lire(&route, &format!("/api/v1/changes?depuis={r}")).await?;
    assert_eq!(etoile["vues"]["favoris"]["modifies"][0]["etoile"], true);
    app.db
        .writer()?
        .execute("DELETE FROM messages WHERE folder_id=1", [])?;
    let retrait = lire(&route, &chemin).await?;
    assert_eq!(retrait["vues"]["reception"]["retires"], json!(["atelier"]));
    assert_eq!(retrait["vues"]["favoris"]["modifies"], json!([]));
    assert_eq!(retrait["compteurs"]["reception"], 0);
    assert_eq!(retrait, lire(&route, &chemin).await?);
    let invalide = reponse(&route, "/api/v1/changes?depuis=-1", Some(1)).await?;
    assert_eq!(
        (invalide.0, &invalide.1["code"]),
        (StatusCode::GONE, &json!("revision_expiree"))
    );
    Ok(())
}

#[tokio::test]
async fn le_journal_est_borne_par_compte_et_reste_lisible_apres_redemarrage() -> Result<(), Error> {
    let app = boite()?;
    {
        let db = app.db.writer()?;
        db.execute("UPDATE change_retention SET revisions=2 WHERE id=1", [])?;
        for uid in 1..=5 {
            lettre(
                &db,
                1,
                uid,
                &format!("fil-{uid}"),
                "atelier@recette.test",
                json!([]),
            )?;
        }
    }
    let fin = revision(&*app.db.reader()?, 1)?;
    let app = app.reopen()?;
    let route = app.router();
    let perdu = reponse(
        &route,
        &format!("/api/v1/changes?depuis={}", fin - 3),
        Some(1),
    )
    .await?;
    assert_eq!(perdu.0, StatusCode::GONE);
    assert_eq!(perdu.1["code"], "revision_expiree");
    let deux = lire(&route, &format!("/api/v1/changes?depuis={}", fin - 2)).await?;
    assert_eq!(deux["revision"], fin);
    assert_eq!(deux["compteurs"]["reception"], 5);
    let db = app.db.reader()?;
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM change_revisions WHERE account_id=1",
            [],
            |r| r.get::<_, i64>(0)
        )?,
        2
    );
    assert_eq!(
        db.query_row(
            "SELECT min(revision) FROM change_items WHERE account_id=1",
            [],
            |r| r.get::<_, i64>(0)
        )?,
        fin - 1
    );
    Ok(())
}

#[tokio::test]
async fn trois_flux_prives_partagent_les_memes_revisions_validees() -> Result<(), Error> {
    let app = boite()?;
    let route = app.router();
    let debut = revision(&*app.db.reader()?, 1)?;
    let connecter = || async {
        let r = route
            .clone()
            .oneshot(
                Request::get("/api/v1/events?compte=1")
                    .header(
                        COOKIE,
                        format!("__Host-pli_session={}", hex::encode(jeton(1))),
                    )
                    .body(Body::empty())?,
            )
            .await?;
        assert_eq!(r.headers()["content-type"], "text/event-stream");
        let mut s = r.into_body().into_data_stream();
        let initial = tokio::time::timeout(Duration::from_secs(2), s.next())
            .await?
            .ok_or("Le flux SSE est fermé.")??;
        assert!(std::str::from_utf8(&initial)?.contains(&format!("id: {debut}\n")));
        Ok::<_, Error>(s)
    };
    let (mut premier, deuxieme, troisieme) =
        tokio::try_join!(connecter(), connecter(), connecter())?;
    {
        let mut db = app.db.writer()?;
        lettre(&db, 3, 1, "etranger", "bob@recette.test", json!([]))?;
        let tx = db.transaction()?;
        lettre(&tx, 1, 1, "annule", "annule@recette.test", json!([]))?;
        tx.rollback()?;
    }
    assert!(
        tokio::time::timeout(Duration::from_millis(30), premier.next())
            .await
            .is_err()
    );
    lettre(
        &*app.db.writer()?,
        1,
        1,
        "lettre-privee",
        "noa@recette.test",
        json!([]),
    )?;
    for mut s in [premier, deuxieme, troisieme] {
        let trame = tokio::time::timeout(Duration::from_secs(2), s.next())
            .await?
            .unwrap()?;
        let trame = std::str::from_utf8(&trame)?;
        assert!(trame.contains("event: revision") && trame.contains("reception"));
        assert!(
            !trame.contains("lettre-privee")
                && !trame.contains("noa@")
                && !trame.contains("Extrait")
        );
    }
    Ok(())
}
