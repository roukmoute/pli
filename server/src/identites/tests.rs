use axum::{
    Router,
    body::{Body, to_bytes},
    http::{
        Method, Request, StatusCode,
        header::{CONTENT_TYPE, COOKIE},
    },
};
use ring::digest::{SHA256, digest};
use rusqlite::params;
use serde_json::{Value, json};
use tower::ServiceExt;

use super::router;
use crate::test_support::{BOITES_DE_TEST, TestApp};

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

fn identite(id: i64, nom: &str, adresse: &str, texte: &str, html: &str) -> Value {
    json!({
        "id": id,
        "nom": nom,
        "adresse": adresse,
        "signature": { "texte": texte, "html": html },
        "par_defaut": true,
    })
}

fn reglage(nom: &str, texte: &str, html: &str) -> Option<Value> {
    Some(json!({ "nom": nom, "signature": { "texte": texte, "html": html } }))
}

#[tokio::test]
async fn chaque_boite_recoit_une_identite_par_defaut_a_son_adresse() {
    let (_app, routeur) = banc();
    for (compte, id, adresse) in [(1, 1, "alice@recette.test"), (2, 2, "bob@recette.test")] {
        let (statut, liste) = appeler(&routeur, Method::GET, "/v1/identities", compte, None).await;
        assert_eq!(statut, StatusCode::OK);
        assert_eq!(
            liste,
            json!({ "identites": [identite(id, "", adresse, "", "")] })
        );
    }
}

#[tokio::test]
async fn regle_le_nom_affiche_et_la_signature_assainie() {
    let (_app, routeur) = banc();
    let (statut, modifiee) = appeler(
        &routeur,
        Method::PUT,
        "/v1/identities/1",
        1,
        reglage(
            "  Alice Müller  ",
            "Alice\r\n\tAtelier",
            "<p>Alice <b>Müller</b><script>alert(1)</script><img src=\"https://suivi.test/p.png\"></p>",
        ),
    )
    .await;
    assert_eq!(statut, StatusCode::OK);
    let attendue = identite(
        1,
        "Alice Müller",
        "alice@recette.test",
        "Alice\n\tAtelier",
        "<p>Alice <b>Müller</b></p>",
    );
    assert_eq!(modifiee, attendue);
    let (_, liste) = appeler(&routeur, Method::GET, "/v1/identities", 1, None).await;
    assert_eq!(liste, json!({ "identites": [attendue] }));
    // L’identité de Bob ne change pas.
    let (_, liste) = appeler(&routeur, Method::GET, "/v1/identities", 2, None).await;
    assert_eq!(
        liste,
        json!({ "identites": [identite(2, "", "bob@recette.test", "", "")] })
    );
}

#[tokio::test]
async fn refuse_un_reglage_invalide_ou_l_identite_d_une_autre_boite() {
    let (_app, routeur) = banc();
    let alice = |url: &'static str, corps: Option<Value>| {
        let routeur = routeur.clone();
        async move { appeler(&routeur, Method::PUT, url, 1, corps).await }
    };
    let (statut, refus) = alice("/v1/identities/2", reglage("Bob", "", "")).await;
    assert_eq!(
        (statut, refus["code"].as_str()),
        (StatusCode::NOT_FOUND, Some("identite_introuvable"))
    );
    let invalides = [
        ("/v1/identities/un", reglage("Alice", "", "")),
        (
            "/v1/identities/1",
            reglage("Alice\nBcc: tous@exemple.test", "", ""),
        ),
        ("/v1/identities/1", reglage(&"é".repeat(101), "", "")),
        ("/v1/identities/1", reglage("Alice", "Alice\u{7}", "")),
        ("/v1/identities/1", reglage("Alice", &"é".repeat(4_001), "")),
        (
            "/v1/identities/1",
            reglage("Alice", "", &"a".repeat(20_001)),
        ),
        ("/v1/identities/1", Some(json!({ "nom": "Alice" }))),
    ];
    for (url, corps) in invalides {
        let (statut, refus) = alice(url, corps.clone()).await;
        assert_eq!(
            (statut, refus["code"].as_str()),
            (StatusCode::UNPROCESSABLE_ENTITY, Some("reglage_invalide")),
            "{corps:?}"
        );
    }
    let (_, liste) = appeler(&routeur, Method::GET, "/v1/identities", 1, None).await;
    assert_eq!(
        liste,
        json!({ "identites": [identite(1, "", "alice@recette.test", "", "")] })
    );
    // Les bornes elles-mêmes sont acceptées.
    let html = format!("<p>{}</p>", "a".repeat(19_993));
    let (statut, modifiee) = alice(
        "/v1/identities/1",
        reglage(&"é".repeat(100), &"é".repeat(4_000), &html),
    )
    .await;
    assert_eq!(statut, StatusCode::OK);
    assert_eq!(
        modifiee["nom"].as_str().map(|n| n.chars().count()),
        Some(100)
    );
    assert_eq!(modifiee["signature"]["html"], html);
}

#[tokio::test]
async fn regle_le_format_et_le_raccourci_d_envoi_de_chaque_boite() {
    let (_app, routeur) = banc();
    let defaut = json!({ "format": "html", "raccourci_envoi": false });
    let (statut, lues) = appeler(&routeur, Method::GET, "/v1/compose-preferences", 1, None).await;
    assert_eq!((statut, lues), (StatusCode::OK, defaut.clone()));
    let voulues = json!({ "format": "texte", "raccourci_envoi": true });
    let (statut, reglees) = appeler(
        &routeur,
        Method::PUT,
        "/v1/compose-preferences",
        1,
        Some(voulues.clone()),
    )
    .await;
    assert_eq!((statut, reglees), (StatusCode::OK, voulues.clone()));
    let (_, lues) = appeler(&routeur, Method::GET, "/v1/compose-preferences", 1, None).await;
    assert_eq!(lues, voulues);
    let (_, lues) = appeler(&routeur, Method::GET, "/v1/compose-preferences", 2, None).await;
    assert_eq!(lues, defaut);
    // Revenir au HTML sans raccourci remplace le réglage.
    let (_, reglees) = appeler(
        &routeur,
        Method::PUT,
        "/v1/compose-preferences",
        1,
        Some(defaut.clone()),
    )
    .await;
    assert_eq!(reglees, defaut);
    for invalide in [
        json!({ "format": "rtf", "raccourci_envoi": true }),
        json!({ "format": "texte" }),
    ] {
        let (statut, refus) = appeler(
            &routeur,
            Method::PUT,
            "/v1/compose-preferences",
            1,
            Some(invalide),
        )
        .await;
        assert_eq!(
            (statut, refus["code"].as_str()),
            (StatusCode::UNPROCESSABLE_ENTITY, Some("reglage_invalide"))
        );
    }
    let (_, lues) = appeler(&routeur, Method::GET, "/v1/compose-preferences", 1, None).await;
    assert_eq!(lues, defaut);
}

#[test]
fn une_signature_sans_html_reprend_son_texte_ligne_a_ligne() {
    let signature = super::Signature {
        texte: "Alice <atelier> & co\nRecette".into(),
        html: String::new(),
    };
    assert_eq!(
        signature.bloc_texte(),
        "\n\n-- \nAlice <atelier> & co\nRecette"
    );
    assert_eq!(
        signature.bloc_html(),
        "<div>-- <br>Alice &lt;atelier&gt; &amp; co<br>Recette</div>"
    );
    let vide = super::Signature::default();
    assert_eq!(
        (vide.bloc_texte(), vide.bloc_html()),
        (String::new(), String::new())
    );
}
