use axum::{
    Router,
    http::{Method, StatusCode},
};
use serde_json::{Value, json};

use super::router;
use crate::test_support::{TestApp, alice_et_bob, appeler};

/// Alice (compte 1) et Bob (compte 2), chacun avec sa session.
fn banc() -> (TestApp, Router) {
    let app = alice_et_bob();
    let routeur = router().with_state(app.db.clone());
    (app, routeur)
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
    // Sans réglage, une lettre peut encore être annulée dix secondes.
    let defaut = json!({ "format": "html", "raccourci_envoi": false, "delai_annulation": 10 });
    let (statut, lues) = appeler(&routeur, Method::GET, "/v1/compose-preferences", 1, None).await;
    assert_eq!((statut, lues), (StatusCode::OK, defaut.clone()));
    let voulues = json!({ "format": "texte", "raccourci_envoi": true, "delai_annulation": 10 });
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
    // Revenir au HTML sans raccourci remplace le réglage. Un réglage qui ne cite pas le
    // délai d’annulation le désactive.
    let (_, reglees) = appeler(
        &routeur,
        Method::PUT,
        "/v1/compose-preferences",
        1,
        Some(json!({ "format": "html", "raccourci_envoi": false })),
    )
    .await;
    let sans_delai = json!({ "format": "html", "raccourci_envoi": false, "delai_annulation": 0 });
    assert_eq!(reglees, sans_delai);
    for invalide in [
        json!({ "format": "rtf", "raccourci_envoi": true }),
        json!({ "format": "texte" }),
        json!({ "format": "texte", "raccourci_envoi": true, "delai_annulation": 7 }),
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
    assert_eq!(lues, sans_delai);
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

#[test]
fn la_migration_donne_dix_secondes_d_annulation_aux_reglages_restes_a_zero() {
    let mut db = rusqlite::Connection::open_in_memory().unwrap();
    crate::db::migrer_jusqu_a(&mut db, 47).unwrap();
    db.execute_batch(crate::test_support::BOITES_DE_TEST)
        .unwrap();
    db.execute_batch(
        "INSERT INTO compose_preferences(account_id,format,send_shortcut,undo_delay)
         VALUES(1,'html',0,0),(2,'text',1,30)",
    )
    .unwrap();
    crate::db::migrer_jusqu_a(&mut db, 48).unwrap();
    let delais: Vec<(i64, i64)> = db
        .prepare("SELECT account_id,undo_delay FROM compose_preferences ORDER BY account_id")
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(delais, [(1, 10), (2, 30)]);
}
