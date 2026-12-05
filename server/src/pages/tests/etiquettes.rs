use super::*;

const COMMUNE: &str = "/api/v1/views/reception?unifiee=1";
const BOB: &str = "/api/v1/accounts/2/etiquette";

async fn enregistrer(
    r: &Router,
    url: &str,
    session: Option<u8>,
    saisie: Value,
) -> Result<(StatusCode, Value), Error> {
    requete(
        r,
        Request::put(url).header("Content-Type", "application/json"),
        session,
        Body::from(saisie.to_string()),
    )
    .await
}

#[tokio::test]
async fn personnalise_une_boite_et_conserve_son_etiquette_apres_redemarrage() -> Result<(), Error> {
    let app = boite()?;
    app.db.writer()?.execute_batch(
        "DELETE FROM mailbox_owners WHERE user_id=2; UPDATE accounts SET user_id=1 WHERE id=2;",
    )?;
    let r = app.router();
    let avant = lire(&r, COMMUNE).await?;
    let boites = &avant["boites"];
    assert_eq!(boites[0]["etiquette"], json!({"nom":"alice","couleur":0}));
    assert_eq!(boites[1]["etiquette"], json!({"nom":"bob","couleur":1}));
    let nom = "é".repeat(32);
    let choix = json!({"nom":nom,"couleur":5});
    assert_eq!(
        enregistrer(
            &r,
            BOB,
            Some(1),
            json!({"nom":format!(" {nom} "),"couleur":5})
        )
        .await?,
        (StatusCode::OK, choix.clone()),
    );
    let revision = boites[1]["revision"].as_i64().unwrap();
    let apres = lire(&r, COMMUNE).await?;
    assert_eq!(apres["boites"][0], boites[0]);
    assert_eq!(apres["boites"][1]["revision"], revision + 1);
    assert_eq!(apres["boites"][1]["etiquette"], choix);
    assert_eq!(
        enregistrer(&r, BOB, Some(1), choix).await?.0,
        StatusCode::OK
    );
    assert_eq!(lire(&r, COMMUNE).await?, apres);
    let second = json!({"nom":"P","couleur":0});
    assert_eq!(
        enregistrer(&r, BOB, Some(1), second.clone()).await?.1,
        second
    );
    drop(r);
    let relu = lire(&app.reopen()?.router(), COMMUNE).await?;
    assert_eq!(relu["boites"][1]["etiquette"], second);
    assert_eq!(relu["boites"][1]["revision"], revision + 2);
    assert_eq!(relu["boites"][0], boites[0]);
    Ok(())
}

#[tokio::test]
async fn refuse_les_valeurs_invalides_et_les_ecritures_hors_du_perimetre() -> Result<(), Error> {
    let app = boite()?;
    let r = app.router();
    let choix = json!({"nom":"Pro","couleur":2});
    assert_eq!(
        enregistrer(&r, BOB, None, choix.clone()).await?.0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        enregistrer(&r, BOB, Some(1), choix.clone()).await?.0,
        StatusCode::FORBIDDEN
    );
    app.db.writer()?.execute_batch(
        "DELETE FROM mailbox_owners WHERE user_id=2; UPDATE accounts SET user_id=1 WHERE id=2;",
    )?;
    assert_eq!(
        enregistrer(&r, BOB, Some(2), choix.clone()).await?.0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        enregistrer(&r, "/api/v1/accounts/3/etiquette", Some(1), choix)
            .await?
            .0,
        StatusCode::FORBIDDEN
    );
    let avant = lire(&r, COMMUNE).await?;
    for invalide in [
        json!({"nom":"  ","couleur":0}),
        json!({"nom":"é".repeat(33),"couleur":0}),
        json!({"nom":"deux\nlignes","couleur":0}),
        json!({"nom":"Pro","couleur":6}),
        json!({"nom":"Pro","couleur":-1}),
        json!({"nom":"Pro"}),
    ] {
        let (code, corps) = enregistrer(&r, BOB, Some(1), invalide).await?;
        assert_eq!(code, StatusCode::BAD_REQUEST);
        assert_eq!(corps["code"], "etiquette_invalide");
    }
    assert_eq!(lire(&r, COMMUNE).await?, avant);
    Ok(())
}
