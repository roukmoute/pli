use axum::{
    body::{Body, to_bytes},
    http::{Request, StatusCode, header::COOKIE},
};
use ring::digest::{SHA256, digest};
use serde_json::{Value, json};
use tower::ServiceExt;

use crate::test_support::{BOITES_DE_TEST, TestApp};

async fn appel(app: &TestApp, methode: &str) -> (StatusCode, Value) {
    let requete = Request::builder()
        .method(methode)
        .uri("/api/v1/training")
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

#[tokio::test]
async fn une_formation_terminee_ne_se_propose_plus_a_sa_boite() {
    let app = TestApp::new().unwrap();
    {
        let db = app.db.writer().unwrap();
        db.execute_batch(BOITES_DE_TEST).unwrap();
        db.execute(
            "INSERT INTO sessions VALUES(?1,1,unixepoch()+3600)",
            [digest(&SHA256, &[1u8; 32]).as_ref()],
        )
        .unwrap();
    }
    assert_eq!(
        appel(&app, "GET").await,
        (StatusCode::OK, json!({"terminee": false}))
    );
    assert_eq!(appel(&app, "POST").await.0, StatusCode::NO_CONTENT);
    // Terminée deux fois, elle garde sa première date.
    assert_eq!(appel(&app, "POST").await.0, StatusCode::NO_CONTENT);
    assert_eq!(
        appel(&app, "GET").await,
        (StatusCode::OK, json!({"terminee": true}))
    );
    let db = app.db.reader().unwrap();
    assert_eq!(
        super::etat(&db, 2).unwrap(),
        super::Etat { terminee: false }
    );
    let lignes: i64 = db
        .query_row("SELECT count(*) FROM training_completions", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(lignes, 1);
}
