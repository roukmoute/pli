use crate::test_support::{TestApp, alice_et_bob, appeler};
use axum::http::{Method, StatusCode};
use serde_json::{Value, json};

fn premiere() -> TestApp {
    let app = alice_et_bob();
    app.db
        .writer()
        .unwrap()
        .execute(
            "INSERT INTO welcome_letters(account_id, topic) VALUES(1, 'bienvenue')",
            [],
        )
        .unwrap();
    app
}

async fn agir(app: &TestApp, compte: u8, action: &str, sujet: &str) -> Value {
    let (statut, reponse) = appeler(
        &app.router(),
        Method::POST,
        "/api/v1/welcome",
        compte,
        Some(json!({"action":action,"sujet":sujet})),
    )
    .await;
    assert_eq!(statut, StatusCode::OK);
    reponse
}

async fn session(app: &TestApp, compte: u8) -> Value {
    let (statut, reponse) =
        appeler(&app.router(), Method::GET, "/api/v1/session", compte, None).await;
    assert_eq!(statut, StatusCode::OK);
    reponse
}

#[tokio::test]
async fn renoncer_est_definitif_et_ne_touche_pas_les_autres_boites() {
    let app = premiere();
    assert_eq!(
        appeler(
            &app.router(),
            Method::POST,
            "/api/v1/welcome",
            3,
            Some(json!({"action":"accepter"}))
        )
        .await
        .0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(agir(&app, 2, "accepter", "").await, json!([]));
    assert!(session(&app, 2).await.get("bienvenue").is_none());
    let attente = json!([{"sujet":"bienvenue","recu":null,"lecture":null}]);
    assert_eq!(agir(&app, 1, "lire", "bienvenue").await, attente);
    assert_eq!(agir(&app, 1, "retirer", "bienvenue").await, attente);
    assert_eq!(session(&app, 1).await["bienvenue"], attente);
    assert_eq!(agir(&app, 1, "passer", "").await, json!([]));
    assert_eq!(agir(&app, 1, "accepter", "").await, json!([]));
    assert!(session(&app, 1).await.get("bienvenue").is_none());
}

#[tokio::test]
async fn une_seule_distribution_et_le_retrait_survit_a_la_relecture() {
    let app = premiere();
    let depot = agir(&app, 1, "accepter", "").await;
    assert_eq!(depot.as_array().unwrap().len(), 1);
    assert!(depot[0]["recu"].is_number());
    assert_eq!(depot[0].get("lecture"), Some(&Value::Null));
    assert_eq!(agir(&app, 1, "passer", "").await, depot);
    assert_eq!(agir(&app, 1, "accepter", "").await, depot);
    let suite = agir(&app, 1, "lire", "bienvenue").await;
    let (accueil, conseils) = suite.as_array().unwrap().split_first().unwrap();
    assert_eq!(accueil["sujet"], "bienvenue");
    assert!(accueil["lecture"].is_number());
    assert_eq!(conseils.len(), 5);
    for conseil in conseils {
        assert_eq!(conseil["recu"], accueil["lecture"]);
        assert_eq!(conseil.get("lecture"), Some(&Value::Null));
    }
    assert_eq!(agir(&app, 1, "lire", "bienvenue").await, suite);
    let lu = agir(&app, 1, "lire", "tri").await;
    assert!(lu[3]["lecture"].is_number());
    let moins = agir(&app, 1, "retirer", "boites").await;
    assert_eq!(moins.as_array().unwrap().len(), 5);
    let mut attendu = moins.clone();
    attendu[0]["lecture"] = Value::Null;
    assert_eq!(agir(&app, 1, "non_lue", "bienvenue").await, attendu);
    let retour = agir(&app, 1, "lire", "bienvenue").await;
    assert_eq!(
        &retour.as_array().unwrap()[1..],
        &moins.as_array().unwrap()[1..]
    );
    assert_eq!(session(&app, 1).await["bienvenue"], retour);
    assert_eq!(agir(&app, 2, "lire", "bienvenue").await, json!([]));
}

#[test]
fn visite_reservee_a_la_premiere_boite_d_une_nouvelle_personne() {
    use crate::{
        admin,
        session::{Mailbox, store},
    };
    let app = alice_et_bob();
    let db = app.db.writer().unwrap();
    db.execute(
        "UPDATE server_profiles SET domains=json_array('recette.test')",
        [],
    )
    .unwrap();
    let profil = admin::for_domain(&db, "recette.test").unwrap().unwrap();
    for (adresse, proprietaire) in [("prive@recette.test", None), ("liee@recette.test", Some(1))] {
        let boite = Mailbox::parse(adresse).unwrap();
        let id = store::nouvelle(&db, &boite, &profil, b"secret fictif", proprietaire).unwrap();
        let lettres = super::lettres(&db, id).unwrap();
        assert_eq!(lettres.len(), usize::from(proprietaire.is_none()));
    }
    let total: i64 = db
        .query_row("SELECT count(*) FROM welcome_letters", [], |r| r.get(0))
        .unwrap();
    assert_eq!(total, 1);
}
