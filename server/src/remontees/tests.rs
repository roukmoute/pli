use axum::{
    body::{Body, to_bytes},
    http::{Request, StatusCode, header::COOKIE},
};
use ring::digest::{SHA256, digest};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use tower::ServiceExt;

use super::stockage::{self, Remontee};
use crate::test_support::{BOITES_DE_TEST, TestApp};

/// Instant de référence des tests.
const MAINTENANT: i64 = 1_800_000_000;
const RECUS: i64 = 1;
const ENVOYES: i64 = 4;

fn boite() -> TestApp {
    let app = TestApp::new().unwrap();
    {
        let db = app.db.writer().unwrap();
        db.execute_batch(BOITES_DE_TEST).unwrap();
        db.execute_batch(
            "INSERT INTO folders(id,account_id,remote_path,role,uidvalidity,uidnext)
             VALUES(4,1,'Sent','sent',1,10)",
        )
        .unwrap();
    }
    app
}

/// Lettre envoyée il y a une heure par l’opération `op`, dans l’état donné.
fn envoi(db: &Connection, op: &str, etat: &str) {
    db.execute(
        "INSERT INTO drafts(account_id,id,identity,recipients,subject,body_text,body_html)
         VALUES(1,?1,'alice@recette.test','{}','Objet','','')",
        [op],
    )
    .unwrap();
    db.execute(
        "INSERT INTO outbox(account_id,id,draft_id,draft_version,message_id,state,sender,
             recipients,blind_header,attachments,subject,created_at,cancelled_at)
         VALUES(1,?1,?1,1,?1||'@recette.test',?2,'alice@recette.test',
             '[\"zoe@exemple.test\"]',x'','[]','Le devis de '||?1,?3,
             CASE ?2 WHEN 'annule' THEN ?3 END)",
        params![op, etat, MAINTENANT - 3600],
    )
    .unwrap();
    db.execute("INSERT INTO send_requests VALUES(1,?1,?1)", [op])
        .unwrap();
}

/// Lettre du fil `fil`, dans le dossier donné, arrivée à l’instant donné.
fn lettre(db: &Connection, dossier: i64, uid: i64, fil: &str, message: &str, quand: i64) {
    db.execute(
        "INSERT INTO messages(account_id,folder_id,uidvalidity,uid,thread_id,message_id,
         sender_address,sender_name,subject,received_at,recipients,flags,size,has_attachments,
         snippet)
         VALUES(1,?1,1,?2,?3,?4,'zoe@exemple.test','Zoé','Re: devis',?5,'{}',?6,15,0,'Extrait')",
        params![
            dossier,
            uid,
            fil,
            message,
            quand,
            json!([r"\Seen"]).to_string()
        ],
    )
    .unwrap();
}

fn lister(db: &Connection) -> (Vec<String>, Vec<String>) {
    let r = stockage::lister(db, 1, MAINTENANT).unwrap();
    let ids = |l: Vec<Remontee>| l.into_iter().map(|r| r.id).collect();
    (ids(r.a_venir), ids(r.remontees))
}

#[test]
fn une_lettre_partie_sans_reponse_remonte_a_l_echeance() {
    let app = boite();
    let db = app.db.writer().unwrap();
    for (op, etat) in [
        ("demain", "classe"),
        ("due", "classe"),
        ("pas-partie", "en_attente"),
    ] {
        envoi(&db, op, etat);
    }
    stockage::retenir(&db, 1, "demain", Some(MAINTENANT + 86_400)).unwrap();
    stockage::retenir(&db, 1, "due", Some(MAINTENANT - 60)).unwrap();
    stockage::retenir(&db, 1, "pas-partie", Some(MAINTENANT - 60)).unwrap();
    // Une opération inconnue ne retient rien.
    stockage::retenir(&db, 1, "inconnue", Some(MAINTENANT)).unwrap();
    assert_eq!(
        lister(&db),
        (
            vec![
                "pas-partie@recette.test".into(),
                "demain@recette.test".into()
            ],
            vec!["due@recette.test".into()],
        )
    );
    // Un renvoi sans date oublie la remontée.
    stockage::retenir(&db, 1, "demain", None).unwrap();
    assert_eq!(lister(&db).0, ["pas-partie@recette.test"]);
}

#[test]
fn une_reponse_ou_un_envoi_qui_n_est_pas_parti_annule_la_remontee() {
    let app = boite();
    let db = app.db.writer().unwrap();
    for (op, etat) in [
        ("repondue", "classe"),
        ("copie", "classe"),
        ("refusee", "refuse"),
        ("annulee", "annule"),
    ] {
        envoi(&db, op, etat);
        stockage::retenir(&db, 1, op, Some(MAINTENANT + 60)).unwrap();
    }
    // La copie classée dans Envoyés ne compte pas ; la réponse reçue, si, même arrivée
    // dans la seconde de l’envoi.
    lettre(
        &db,
        ENVOYES,
        1,
        "f1",
        "repondue@recette.test",
        MAINTENANT - 3000,
    );
    lettre(
        &db,
        RECUS,
        2,
        "f1",
        "reponse@exemple.test",
        MAINTENANT - 3600,
    );
    // Une lettre envoyée à soi-même revient dans la Réception sous le même Message-ID.
    lettre(
        &db,
        ENVOYES,
        3,
        "f2",
        "copie@recette.test",
        MAINTENANT - 3000,
    );
    lettre(&db, RECUS, 4, "f2", "copie@recette.test", MAINTENANT - 2900);
    let r = stockage::lister(&db, 1, MAINTENANT).unwrap();
    assert_eq!(r.remontees, []);
    assert_eq!(
        r.a_venir,
        [Remontee {
            id: "copie@recette.test".into(),
            objet: "Le devis de copie".into(),
            destinataires: vec!["zoe@exemple.test".into()],
            envoye_le: MAINTENANT - 3600,
            remonte_le: MAINTENANT + 60,
            fil: Some("f2".into()),
        }]
    );
    // Une réponse antérieure à l’envoi ne l’annule pas.
    envoi(&db, "ancienne", "classe");
    stockage::retenir(&db, 1, "ancienne", Some(MAINTENANT + 60)).unwrap();
    lettre(
        &db,
        ENVOYES,
        5,
        "f3",
        "ancienne@recette.test",
        MAINTENANT - 3000,
    );
    lettre(&db, RECUS, 6, "f3", "avant@exemple.test", MAINTENANT - 7200);
    assert_eq!(
        lister(&db).0,
        ["ancienne@recette.test", "copie@recette.test"]
    );
}

#[test]
fn une_remontee_se_retire_et_une_date_se_place_dans_l_annee() {
    let app = boite();
    let db = app.db.writer().unwrap();
    envoi(&db, "retiree", "accepte");
    stockage::retenir(&db, 1, "retiree", Some(MAINTENANT - 1)).unwrap();
    assert_eq!(lister(&db).1, ["retiree@recette.test"]);
    stockage::retirer(&db, 1, "retiree@recette.test").unwrap();
    assert_eq!(lister(&db), (vec![], vec![]));
    for (date, lisible) in [
        (None, true),
        (Some(MAINTENANT), false),
        (Some(MAINTENANT + 1), true),
        (Some(MAINTENANT + super::HORIZON), true),
        (Some(MAINTENANT + super::HORIZON + 1), false),
    ] {
        assert_eq!(super::date_lisible(date, MAINTENANT), lisible, "{date:?}");
    }
}

async fn appel(
    app: &TestApp,
    methode: &str,
    chemin: &str,
    corps: Option<Value>,
) -> (StatusCode, Value) {
    let requete = Request::builder()
        .method(methode)
        .uri(chemin)
        .header(
            COOKIE,
            format!("__Host-pli_session={}", hex::encode([1u8; 32])),
        )
        .header("content-type", "application/json");
    let corps = corps.map_or_else(Body::empty, |c| Body::from(c.to_string()));
    let reponse = app
        .router()
        .oneshot(requete.body(corps).unwrap())
        .await
        .unwrap();
    let statut = reponse.status();
    let octets = to_bytes(reponse.into_body(), usize::MAX).await.unwrap();
    (
        statut,
        serde_json::from_slice(&octets).unwrap_or(Value::Null),
    )
}

#[tokio::test]
async fn les_remontees_se_lisent_et_se_retirent_et_l_envoi_refuse_une_date_passee() {
    let app = boite();
    {
        let db = app.db.writer().unwrap();
        db.execute(
            "INSERT INTO sessions VALUES(?1,1,unixepoch()+3600)",
            [digest(&SHA256, &[1u8; 32]).as_ref()],
        )
        .unwrap();
        envoi(&db, "lointaine", "classe");
        stockage::retenir(&db, 1, "lointaine", Some(i64::MAX / 2)).unwrap();
    }
    let (statut, lu) = appel(&app, "GET", "/api/v1/bubble-ups", None).await;
    assert_eq!(statut, StatusCode::OK);
    assert_eq!(lu["remontees"], json!([]));
    assert_eq!(lu["a_venir"][0]["id"], json!("lointaine@recette.test"));
    assert_eq!(
        lu["a_venir"][0]["destinataires"],
        json!(["zoe@exemple.test"])
    );
    let (statut, _) = appel(
        &app,
        "DELETE",
        "/api/v1/bubble-ups/lointaine@recette.test",
        None,
    )
    .await;
    assert_eq!(statut, StatusCode::NO_CONTENT);
    let (_, lu) = appel(&app, "GET", "/api/v1/bubble-ups", None).await;
    assert_eq!(lu, json!({"a_venir": [], "remontees": []}));
    // Une date de remontée déjà passée rend la demande d’envoi invalide.
    let (statut, corps) = appel(
        &app,
        "POST",
        "/api/v1/drafts/0b9c5f9e-61c4-4e6c-9a3c-6f3fbf9d0d11/send",
        Some(json!({
            "operation": "6f9a7f0e-3a2b-4c1d-8e5f-1a2b3c4d5e6f",
            "version_attendue": 1,
            // Hier, à l’heure du service : la date est passée.
            "remonter_le": crate::horloge::maintenant() - 86_400,
        })),
    )
    .await;
    assert_eq!(
        (statut, &corps["code"]),
        (StatusCode::BAD_REQUEST, &json!("envoi_invalide"))
    );
    // Une date à venir passe ce contrôle : seul le brouillon, absent, manque.
    let (statut, _) = appel(
        &app,
        "POST",
        "/api/v1/drafts/0b9c5f9e-61c4-4e6c-9a3c-6f3fbf9d0d11/send",
        Some(json!({
            "operation": "6f9a7f0e-3a2b-4c1d-8e5f-1a2b3c4d5e6f",
            "version_attendue": 1,
            "remonter_le": crate::horloge::maintenant() + 86_400,
        })),
    )
    .await;
    assert_ne!(statut, StatusCode::BAD_REQUEST);
}
