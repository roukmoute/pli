//! Réglages de l’instance, et ce que chaque compte peut en surcharger.

use super::*;

fn reglages(modifiable: bool, lignes: Value) -> Value {
    json!({
        "theme": { "valeur": "systeme", "modifiable": modifiable },
        "langue": { "valeur": "en", "modifiable": modifiable },
        "format_horaire": { "valeur": "12h", "modifiable": modifiable },
        "largeur_lecture": { "valeur": "large", "modifiable": modifiable },
        "densite": { "valeur": "compacte", "modifiable": modifiable },
        "lignes_par_page": { "valeur": lignes, "modifiable": modifiable },
    })
}

#[tokio::test]
async fn l_administration_lit_puis_fixe_les_reglages_de_l_instance() -> Result<(), Error> {
    let (_app, router) = banc()?;
    let (status, lus) = json(&router, Method::GET, "/preferences", &Value::Null).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        lus,
        json!({
            "theme": { "valeur": "clair", "modifiable": true },
            "langue": { "valeur": "fr", "modifiable": true },
            "format_horaire": { "valeur": "24h", "modifiable": true },
            "largeur_lecture": { "valeur": "normale", "modifiable": true },
            "densite": { "valeur": "confortable", "modifiable": true },
            "lignes_par_page": { "valeur": null, "modifiable": true },
        })
    );
    for (modifiable, lignes) in [(false, json!(20)), (true, json!(1)), (false, json!(100))] {
        let voulus = reglages(modifiable, lignes);
        let (status, rendus) = json(&router, Method::PUT, "/preferences", &voulus).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(rendus, voulus);
        assert_eq!(
            json(&router, Method::GET, "/preferences", &Value::Null)
                .await
                .1,
            voulus
        );
    }
    Ok(())
}

#[tokio::test]
async fn refuse_un_reglage_illisible_et_garde_le_precedent() -> Result<(), Error> {
    let (_app, router) = banc()?;
    let avant = json(&router, Method::GET, "/preferences", &Value::Null)
        .await
        .1;
    let mut sans_langue = reglages(true, json!(30));
    sans_langue.as_object_mut().unwrap().remove("langue");
    for voulus in [
        reglages(true, json!(0)),
        reglages(true, json!(101)),
        json!({ "langue": "de" }),
        sans_langue,
    ] {
        let (status, corps) = json(&router, Method::PUT, "/preferences", &voulus).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{voulus}");
        assert_eq!(corps["code"], "reglage_invalide", "{voulus}");
    }
    assert_eq!(
        json(&router, Method::GET, "/preferences", &Value::Null)
            .await
            .1,
        avant
    );
    Ok(())
}

#[tokio::test]
async fn sans_jeton_les_reglages_de_l_instance_restent_fermes() -> Result<(), Error> {
    let app = TestApp::new()?;
    let router = configured(&app, Some(TOKEN), true);
    let response = router
        .oneshot(
            Request::builder()
                .uri(format!("{API}/preferences"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    Ok(())
}
