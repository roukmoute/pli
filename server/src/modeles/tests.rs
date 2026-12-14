use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Method, Request, StatusCode, header::CONTENT_TYPE, header::COOKIE},
};
use ring::digest::{SHA256, digest};
use rusqlite::params;
use serde_json::{Value, json};
use tower::ServiceExt;

use super::router;
use crate::{
    Error,
    operations::identifiant,
    test_support::{BOITES_DE_TEST, TestApp},
};

/// Alice (compte 1) et Bob (compte 2), chacun avec sa session.
fn banc() -> (TestApp, Router) {
    let app = TestApp::new().unwrap();
    {
        let db = app.db.writer().unwrap();
        db.execute_batch(BOITES_DE_TEST).unwrap();
        for compte in [1u8, 2] {
            db.execute(
                "INSERT INTO sessions VALUES(?1,?2,unixepoch()+3600)",
                params![digest(&SHA256, &[compte; 32]).as_ref(), compte],
            )
            .unwrap();
        }
    }
    let routeur = router().with_state(app.db.clone());
    (app, routeur)
}

async fn appeler(
    routeur: &Router,
    methode: Method,
    url: &str,
    compte: u8,
    corps: Option<Value>,
) -> (StatusCode, Value) {
    let requete = Request::builder()
        .method(methode)
        .uri(url)
        .header(
            COOKIE,
            format!("__Host-pli_session={}", hex::encode([compte; 32])),
        )
        .header(CONTENT_TYPE, "application/json")
        .body(corps.map_or_else(Body::empty, |c| Body::from(c.to_string())))
        .unwrap();
    let reponse = routeur.clone().oneshot(requete).await.unwrap();
    let statut = reponse.status();
    let octets = to_bytes(reponse.into_body(), usize::MAX).await.unwrap();
    (
        statut,
        serde_json::from_slice(&octets).unwrap_or(Value::Null),
    )
}

fn noms(liste: &Value) -> Vec<&str> {
    liste["modeles"]
        .as_array()
        .unwrap()
        .iter()
        .map(|m| m["nom"].as_str().unwrap())
        .collect()
}

#[tokio::test]
async fn cree_liste_modifie_et_supprime_un_modele_au_html_assaini() -> Result<(), Error> {
    let (_app, routeur) = banc();
    let (statut, vide) = appeler(&routeur, Method::GET, "/v1/templates", 1, None).await;
    assert_eq!((statut, vide), (StatusCode::OK, json!({"modeles": []})));
    let (statut, cree) = appeler(
        &routeur,
        Method::POST,
        "/v1/templates",
        1,
        Some(json!({
            "nom": "  Relance de devis ",
            "objet": "Votre devis",
            "texte": "Bonjour,\nOù en est le devis ?",
            "html": "<p onclick=\"voler()\">Bonjour,</p><script>voler()</script><img src=\"https://espion.test/p.gif\"><p>Où en est le devis ?</p>",
        })),
    )
    .await;
    assert_eq!(statut, StatusCode::CREATED, "{cree}");
    assert!(identifiant(cree["id"].as_str().unwrap()));
    assert_eq!(cree["nom"], "Relance de devis");
    assert_eq!(cree["objet"], "Votre devis");
    assert_eq!(cree["texte"], "Bonjour,\nOù en est le devis ?");
    // Ni script, ni gestionnaire d’évènement, ni image distante.
    assert_eq!(cree["html"], "<p>Bonjour,</p><p>Où en est le devis ?</p>");
    assert!(cree["modifie"].as_i64().is_some_and(|m| m > 0));
    let id = cree["id"].as_str().unwrap().to_string();

    let (statut, modifie) = appeler(
        &routeur,
        Method::PUT,
        &format!("/v1/templates/{id}"),
        1,
        Some(json!({"nom": "Relance", "objet": "Votre devis, encore", "texte": "Bonjour.", "html": "<p>Bonjour.</p>"})),
    )
    .await;
    assert_eq!(statut, StatusCode::OK);
    assert_eq!(
        (
            modifie["id"].as_str(),
            modifie["nom"].as_str(),
            modifie["objet"].as_str(),
            modifie["html"].as_str()
        ),
        (
            Some(id.as_str()),
            Some("Relance"),
            Some("Votre devis, encore"),
            Some("<p>Bonjour.</p>")
        )
    );
    // Sans objet ni corps, un modèle garde des champs vides.
    let (statut, court) = appeler(
        &routeur,
        Method::POST,
        "/v1/templates",
        1,
        Some(json!({"nom": "abc"})),
    )
    .await;
    assert_eq!(statut, StatusCode::CREATED);
    assert_eq!(
        (
            court["objet"].as_str(),
            court["texte"].as_str(),
            court["html"].as_str()
        ),
        (Some(""), Some(""), Some(""))
    );
    let (_, liste) = appeler(&routeur, Method::GET, "/v1/templates", 1, None).await;
    assert_eq!(noms(&liste), ["abc", "Relance"]);

    let (statut, _) = appeler(
        &routeur,
        Method::DELETE,
        &format!("/v1/templates/{id}"),
        1,
        None,
    )
    .await;
    assert_eq!(statut, StatusCode::NO_CONTENT);
    let (_, liste) = appeler(&routeur, Method::GET, "/v1/templates", 1, None).await;
    assert_eq!(noms(&liste), ["abc"]);
    let (statut, refus) = appeler(
        &routeur,
        Method::DELETE,
        &format!("/v1/templates/{id}"),
        1,
        None,
    )
    .await;
    assert_eq!(
        (statut, refus["code"].as_str()),
        (StatusCode::NOT_FOUND, Some("modele_introuvable"))
    );
    Ok(())
}

#[tokio::test]
async fn garde_les_modeles_d_un_compte_hors_de_portee_d_un_autre() -> Result<(), Error> {
    let (_app, routeur) = banc();
    let (_, cree) = appeler(
        &routeur,
        Method::POST,
        "/v1/templates",
        1,
        Some(json!({"nom": "Privé", "texte": "secret"})),
    )
    .await;
    let url = format!("/v1/templates/{}", cree["id"].as_str().unwrap());
    let (_, liste) = appeler(&routeur, Method::GET, "/v1/templates", 2, None).await;
    assert!(noms(&liste).is_empty());
    let (statut, refus) =
        appeler(&routeur, Method::PUT, &url, 2, Some(json!({"nom": "Volé"}))).await;
    assert_eq!(
        (statut, refus["code"].as_str()),
        (StatusCode::NOT_FOUND, Some("modele_introuvable"))
    );
    let (statut, _) = appeler(&routeur, Method::DELETE, &url, 2, None).await;
    assert_eq!(statut, StatusCode::NOT_FOUND);
    // Bob peut reprendre le même nom chez lui, et le modèle d’Alice reste intact.
    let (statut, _) = appeler(
        &routeur,
        Method::POST,
        "/v1/templates",
        2,
        Some(json!({"nom": "Privé"})),
    )
    .await;
    assert_eq!(statut, StatusCode::CREATED);
    let (_, liste) = appeler(&routeur, Method::GET, "/v1/templates", 1, None).await;
    assert_eq!(
        (noms(&liste), liste["modeles"][0]["texte"].as_str()),
        (vec!["Privé"], Some("secret"))
    );
    let (statut, _) = appeler(&routeur, Method::GET, "/v1/templates", 0, None).await;
    assert_eq!(statut, StatusCode::UNAUTHORIZED);
    Ok(())
}

#[tokio::test]
async fn refuse_un_modele_invalide_ou_un_nom_deja_pris() -> Result<(), Error> {
    let (_app, routeur) = banc();
    let (_, premier) = appeler(
        &routeur,
        Method::POST,
        "/v1/templates",
        1,
        Some(json!({"nom": "Accueil"})),
    )
    .await;
    appeler(
        &routeur,
        Method::POST,
        "/v1/templates",
        1,
        Some(json!({"nom": "Relance"})),
    )
    .await;
    for corps in [
        json!({"nom": "   "}),
        json!({"nom": "n".repeat(101)}),
        json!({"nom": "deux\nlignes"}),
        json!({"nom": "Objet", "objet": "deux\nlignes"}),
        json!({"nom": "Objet", "objet": "o".repeat(256)}),
        json!({"nom": "Texte", "texte": "t".repeat(100_001)}),
        json!({"nom": "HTML", "html": "h".repeat(200_001)}),
        json!({"nom": "Autre", "autre": 1}),
        json!({"objet": "sans nom"}),
    ] {
        let (statut, refus) =
            appeler(&routeur, Method::POST, "/v1/templates", 1, Some(corps)).await;
        assert_eq!(
            (statut, refus["code"].as_str()),
            (StatusCode::UNPROCESSABLE_ENTITY, Some("modele_invalide"))
        );
    }
    // Aux limites, le modèle passe.
    let (statut, _) = appeler(
        &routeur,
        Method::POST,
        "/v1/templates",
        1,
        Some(json!({"nom": "é".repeat(100), "objet": "o".repeat(255), "texte": "t".repeat(100_000), "html": "h".repeat(200_000)})),
    )
    .await;
    assert_eq!(statut, StatusCode::CREATED);
    let (statut, refus) = appeler(
        &routeur,
        Method::POST,
        "/v1/templates",
        1,
        Some(json!({"nom": "Accueil"})),
    )
    .await;
    assert_eq!(
        (statut, refus["code"].as_str()),
        (StatusCode::CONFLICT, Some("nom_pris"))
    );
    let url = format!("/v1/templates/{}", premier["id"].as_str().unwrap());
    let (statut, refus) = appeler(
        &routeur,
        Method::PUT,
        &url,
        1,
        Some(json!({"nom": "Relance"})),
    )
    .await;
    assert_eq!(
        (statut, refus["code"].as_str()),
        (StatusCode::CONFLICT, Some("nom_pris"))
    );
    // Garder son propre nom n’est pas un conflit.
    let (statut, _) = appeler(
        &routeur,
        Method::PUT,
        &url,
        1,
        Some(json!({"nom": "Accueil", "texte": "Bienvenue."})),
    )
    .await;
    assert_eq!(statut, StatusCode::OK);
    let (statut, refus) = appeler(&routeur, Method::PUT, &url, 1, Some(json!({"nom": ""}))).await;
    assert_eq!(
        (statut, refus["code"].as_str()),
        (StatusCode::UNPROCESSABLE_ENTITY, Some("modele_invalide"))
    );
    let (statut, refus) = appeler(
        &routeur,
        Method::PUT,
        "/v1/templates/inconnu",
        1,
        Some(json!({"nom": "Neuf"})),
    )
    .await;
    assert_eq!(
        (statut, refus["code"].as_str()),
        (StatusCode::NOT_FOUND, Some("modele_introuvable"))
    );
    Ok(())
}

#[tokio::test]
async fn range_les_modeles_par_nom_sans_tenir_compte_de_la_casse() -> Result<(), Error> {
    let (_app, routeur) = banc();
    for nom in ["relance", "Accueil", "Zèbre", "bilan"] {
        appeler(
            &routeur,
            Method::POST,
            "/v1/templates",
            1,
            Some(json!({"nom": nom})),
        )
        .await;
    }
    let (_, liste) = appeler(&routeur, Method::GET, "/v1/templates", 1, None).await;
    assert_eq!(noms(&liste), ["Accueil", "bilan", "relance", "Zèbre"]);
    Ok(())
}
