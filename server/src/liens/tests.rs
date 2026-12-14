use axum::{
    Router,
    body::Body,
    http::{Method, Request, StatusCode, header},
    routing::get,
};
use http_body_util::BodyExt;
use ring::digest::{SHA256, digest};
use rusqlite::params;
use serde_json::{Value, json};
use tower::ServiceExt;

use super::{ouvrir, router};
use crate::test_support::{BOITES_DE_TEST, TestApp, appeler};

const CONTENU: &[u8] = b"Rapport de l'atelier.";

struct Banc {
    app: TestApp,
    routeur: Router,
}

/// Alice (compte 1) garde `rapport.txt` dans « Mes fichiers » ; Bob (compte 2) n’a rien.
fn banc() -> Banc {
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
        db.execute(
            "INSERT INTO files(account_id,id,kind,name,media_type,size,location,created_at,updated_at)
             VALUES(1,'f1','fichier','rapport.txt','text/plain',?1,'1/mes-fichiers/f1',1,1)",
            [i64::try_from(CONTENU.len()).unwrap()],
        )
        .unwrap();
    }
    let dossier = app.db.fichiers().join("1/mes-fichiers");
    std::fs::create_dir_all(&dossier).unwrap();
    std::fs::write(dossier.join("f1"), CONTENU).unwrap();
    let routeur = router()
        .route("/p/{jeton}", get(ouvrir))
        .with_state(app.db.clone());
    Banc { app, routeur }
}

impl Banc {
    async fn appeler(
        &self,
        compte: u8,
        methode: Method,
        url: &str,
        corps: Option<Value>,
    ) -> (StatusCode, Value) {
        appeler(&self.routeur, methode, url, compte, corps).await
    }

    async fn creer(&self, compte: u8, jours: i64) -> (StatusCode, Value) {
        self.appeler(
            compte,
            Method::POST,
            "/v1/files/f1/links",
            Some(json!({ "jours": jours })),
        )
        .await
    }

    /// Ouvre un chemin sans session ni cookie : statut, en-têtes et octets.
    async fn ouvrir(&self, chemin: &str) -> (StatusCode, header::HeaderMap, Vec<u8>) {
        let requete = Request::builder().uri(chemin).body(Body::empty()).unwrap();
        let reponse = self.routeur.clone().oneshot(requete).await.unwrap();
        let statut = reponse.status();
        let entetes = reponse.headers().clone();
        let octets = reponse.into_body().collect().await.unwrap().to_bytes();
        (statut, entetes, octets.to_vec())
    }
}

#[tokio::test]
async fn cree_ouvre_liste_puis_revoque_un_lien() {
    let banc = banc();
    let (statut, lien) = banc.creer(1, 7).await;
    assert_eq!(statut, StatusCode::CREATED, "{lien}");
    let chemin = lien["chemin"].as_str().unwrap();
    let jeton = chemin.strip_prefix("/p/").unwrap();
    assert!(
        jeton.len() == 64 && jeton.bytes().all(|o| o.is_ascii_hexdigit()),
        "{jeton}"
    );
    assert_eq!(
        lien["expire_a"].as_i64().unwrap() - lien["cree_a"].as_i64().unwrap(),
        7 * 86_400
    );
    // Le jeton n’est gardé que haché.
    let (empreinte, fichier, version): (Vec<u8>, String, i64) = banc
        .app
        .db
        .reader()
        .unwrap()
        .query_row(
            "SELECT token_hash, file_id, file_version FROM share_links",
            [],
            |l| Ok((l.get(0)?, l.get(1)?, l.get(2)?)),
        )
        .unwrap();
    assert_eq!(empreinte, digest(&SHA256, jeton.as_bytes()).as_ref());
    assert_eq!((fichier.as_str(), version), ("f1", 1));

    let (statut, entetes, octets) = banc.ouvrir(chemin).await;
    assert_eq!((statut, octets.as_slice()), (StatusCode::OK, CONTENU));
    for (nom, valeur) in [
        (header::CONTENT_TYPE, "application/octet-stream"),
        (
            header::CONTENT_DISPOSITION,
            "attachment; filename*=UTF-8''rapport%2Etxt",
        ),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        (header::CACHE_CONTROL, "private, no-store"),
        (header::REFERRER_POLICY, "no-referrer"),
    ] {
        assert_eq!(entetes.get(&nom).unwrap(), valeur, "{nom}");
    }

    let (statut, liste) = banc
        .appeler(1, Method::GET, "/v1/files/f1/links", None)
        .await;
    assert_eq!(statut, StatusCode::OK);
    assert_eq!(
        liste,
        json!([{ "id": lien["id"], "cree_a": lien["cree_a"],
                 "expire_a": lien["expire_a"], "revoque_a": null }])
    );
    let url = format!("/v1/files/f1/links/{}", lien["id"].as_str().unwrap());
    let (statut, _) = banc.appeler(1, Method::DELETE, &url, None).await;
    assert_eq!(statut, StatusCode::NO_CONTENT);
    assert_eq!(banc.ouvrir(chemin).await.0, StatusCode::GONE);
    let (_, liste) = banc
        .appeler(1, Method::GET, "/v1/files/f1/links", None)
        .await;
    assert_eq!(liste, json!([]));
    let (statut, refus) = banc.appeler(1, Method::DELETE, &url, None).await;
    assert_eq!(
        (statut, refus["code"].as_str()),
        (StatusCode::NOT_FOUND, Some("lien_introuvable"))
    );
}

#[tokio::test]
async fn refuse_une_duree_invalide_et_le_fichier_d_un_autre_compte() {
    let banc = banc();
    for jours in [0, 2, 365] {
        let (statut, refus) = banc.creer(1, jours).await;
        assert_eq!(
            (statut, refus["code"].as_str()),
            (StatusCode::UNPROCESSABLE_ENTITY, Some("duree_invalide")),
            "{jours}"
        );
    }
    let (statut, _) = banc
        .appeler(1, Method::POST, "/v1/files/f1/links", Some(json!({})))
        .await;
    assert_eq!(statut, StatusCode::UNPROCESSABLE_ENTITY);
    let (_, lien) = banc.creer(1, 1).await;
    // Bob ne voit, ne crée ni ne révoque aucun lien du fichier d’Alice.
    let (statut, refus) = banc.creer(2, 7).await;
    assert_eq!(
        (statut, refus["code"].as_str()),
        (StatusCode::NOT_FOUND, Some("fichier_introuvable"))
    );
    let (statut, _) = banc
        .appeler(2, Method::GET, "/v1/files/f1/links", None)
        .await;
    assert_eq!(statut, StatusCode::NOT_FOUND);
    let url = format!("/v1/files/f1/links/{}", lien["id"].as_str().unwrap());
    let (statut, _) = banc.appeler(2, Method::DELETE, &url, None).await;
    assert_eq!(statut, StatusCode::NOT_FOUND);
    assert_eq!(
        banc.ouvrir(lien["chemin"].as_str().unwrap()).await.0,
        StatusCode::OK
    );
    // Un dossier n’a pas de lien.
    banc.app
        .db
        .writer()
        .unwrap()
        .execute(
            "INSERT INTO files(account_id,id,kind,name,created_at,updated_at)
             VALUES(1,'d1','dossier','Archives',1,1)",
            [],
        )
        .unwrap();
    let (statut, _) = banc
        .appeler(
            1,
            Method::POST,
            "/v1/files/d1/links",
            Some(json!({ "jours": 7 })),
        )
        .await;
    assert_eq!(statut, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn un_lien_qui_ne_sert_plus_ne_dit_rien_du_fichier() {
    let banc = banc();
    let (_, expire) = banc.creer(1, 1).await;
    let (_, revoque) = banc.creer(1, 30).await;
    let (_, supprime) = banc.creer(1, 90).await;
    let id = |lien: &Value| lien["id"].as_str().unwrap().to_owned();
    {
        let db = banc.app.db.writer().unwrap();
        db.execute(
            "UPDATE share_links SET created_at=unixepoch()-10, expires_at=unixepoch()-5
             WHERE id=?1",
            [id(&expire)],
        )
        .unwrap();
        db.execute(
            "UPDATE share_links SET revoked_at=unixepoch() WHERE id=?1",
            [id(&revoque)],
        )
        .unwrap();
    }
    let attendu = banc.ouvrir(&format!("/p/{}", "0".repeat(64))).await;
    assert_eq!(attendu.0, StatusCode::GONE);
    assert_eq!(attendu.1.get(header::CACHE_CONTROL).unwrap(), "no-store");
    let (statut_supprime, ..) = banc.ouvrir(supprime["chemin"].as_str().unwrap()).await;
    assert_eq!(statut_supprime, StatusCode::OK);
    // Supprimer le fichier supprime ses liens.
    banc.app
        .db
        .writer()
        .unwrap()
        .execute("DELETE FROM files WHERE account_id=1 AND id='f1'", [])
        .unwrap();
    let majuscules = supprime["chemin"].as_str().unwrap().to_ascii_uppercase();
    for chemin in [
        expire["chemin"].as_str().unwrap(),
        revoque["chemin"].as_str().unwrap(),
        supprime["chemin"].as_str().unwrap(),
        "/p/abc",
        &majuscules.replace("/P/", "/p/"),
        &format!("/p/{}", "z".repeat(64)),
    ] {
        let (statut, _, octets) = banc.ouvrir(chemin).await;
        assert_eq!(
            (statut, octets.as_slice()),
            (attendu.0, attendu.2.as_slice()),
            "{chemin}"
        );
    }
    let liens: i64 = banc
        .app
        .db
        .reader()
        .unwrap()
        .query_row("SELECT count(*) FROM share_links", [], |l| l.get(0))
        .unwrap();
    assert_eq!(liens, 0);
}
