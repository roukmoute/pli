use axum::{
    body::{Body, to_bytes},
    http::{Request, StatusCode, header::COOKIE},
};
use ring::digest::{SHA256, digest};
use serde_json::{Value, json};
use tower::ServiceExt;

use super::{Visite, presentation, visite};
use crate::test_support::{BOITES_DE_TEST, TestApp};

async fn appel(app: &TestApp, chemin: &str) -> (StatusCode, Value) {
    let requete = Request::builder()
        .method("POST")
        .uri(chemin)
        .header(
            COOKIE,
            format!("__Host-pli_session={}", hex::encode([1u8; 32])),
        )
        .body(Body::empty())
        .unwrap();
    let reponse = app.router().oneshot(requete).await.unwrap();
    let statut = reponse.status();
    let octets = to_bytes(reponse.into_body(), usize::MAX).await.unwrap();
    (
        statut,
        serde_json::from_slice(&octets).unwrap_or(Value::Null),
    )
}

fn boite() -> TestApp {
    let app = TestApp::new().unwrap();
    let db = app.db.writer().unwrap();
    db.execute_batch(BOITES_DE_TEST).unwrap();
    db.execute(
        "INSERT INTO sessions VALUES(?1,1,unixepoch()+3600)",
        [digest(&SHA256, &[1u8; 32]).as_ref()],
    )
    .unwrap();
    drop(db);
    app
}

#[tokio::test]
async fn chaque_visite_rend_la_precedente_et_la_presentation_ne_s_ouvre_qu_une_fois() {
    let app = boite();
    assert_eq!(
        appel(&app, "/api/v1/feed/visit").await,
        (
            StatusCode::OK,
            json!({"precedente": null, "presentee": false})
        )
    );
    let (statut, seconde) = appel(&app, "/api/v1/feed/visit").await;
    assert_eq!(statut, StatusCode::OK);
    assert!(seconde["precedente"].as_i64().unwrap() > 1_700_000_000);
    assert_eq!(seconde["presentee"], false);
    assert_eq!(
        appel(&app, "/api/v1/feed/presentation").await.0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(appel(&app, "/api/v1/feed/visit").await.1["presentee"], true);
}

#[test]
fn la_visite_avance_sans_toucher_a_la_presentation_ni_a_l_autre_boite() {
    let app = boite();
    let db = app.db.writer().unwrap();
    assert_eq!(
        visite(&db, 1, 100).unwrap(),
        Visite {
            precedente: None,
            presentee: false
        }
    );
    presentation(&db, 1, 150).unwrap();
    presentation(&db, 1, 170).unwrap();
    assert_eq!(
        visite(&db, 1, 200).unwrap(),
        Visite {
            precedente: Some(100),
            presentee: true
        }
    );
    assert_eq!(
        visite(&db, 1, 300).unwrap(),
        Visite {
            precedente: Some(200),
            presentee: true
        }
    );
    assert_eq!(
        visite(&db, 2, 300).unwrap(),
        Visite {
            precedente: None,
            presentee: false
        }
    );
    let premiere: i64 = db
        .query_row(
            "SELECT presented_at FROM feed_states WHERE account_id=1",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(premiere, 150);
}
