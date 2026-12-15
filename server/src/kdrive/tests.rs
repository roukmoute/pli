use axum::{
    Router,
    http::{Method, StatusCode},
};
use rusqlite::params;
use serde_json::{Value, json};
use tokio::net::TcpListener;
use tower::ServiceExt;

use super::{Integration, media_retenu, router, stockage};
use crate::{
    brouillons::Limite,
    infomaniak_api::{
        Api,
        fausse::{
            FausseApi,
            kdrive::{DRIVE, devis},
        },
    },
    mes_fichiers::quota::Quota,
    test_support::{TestApp, alice_et_bob, appeler, cle_de_session},
};

const JETON: &str = "jeton-api-de-test";
const BROUILLON: &str = "00000000-0000-4000-8000-0000000000a1";
const PIECE: &str = "00000000-0000-4000-8000-0000000000b1";
/// La taille de notes.txt, qui passe tout juste ; le devis la dépasse.
const LIMITE: u64 = 16;

struct Banc {
    app: TestApp,
    routeur: Router,
    fausse: FausseApi,
}

/// Alice (compte 1) et Bob (compte 2), chacun avec sa session et un brouillon, devant la
/// fausse API.
async fn banc() -> Banc {
    let fausse = FausseApi::new(JETON, 4242);
    let ecoute = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let url = format!("http://{}", ecoute.local_addr().unwrap());
    let routeur_fausse = fausse.router();
    tokio::spawn(async move {
        axum::serve(ecoute, routeur_fausse).await.unwrap();
    });
    let app = alice_et_bob();
    {
        let db = app.db.writer().unwrap();
        for compte in [1u8, 2] {
            db.execute(
                "INSERT INTO drafts(account_id,id,identity,recipients,subject,body_text,body_html)
                 VALUES(?1,?2,'boite@recette.test','[]','Devis','Bonjour','<p>Bonjour</p>')",
                params![compte, BROUILLON],
            )
            .unwrap();
        }
    }
    let integration = Integration::new(Api::new(&url, true).unwrap(), cle_de_session());
    let routeur = router(integration, Limite(LIMITE), Quota(1 << 20)).with_state(app.db.clone());
    Banc {
        app,
        routeur,
        fausse,
    }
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

    async fn alice(&self, methode: Method, url: &str, corps: Option<Value>) -> (StatusCode, Value) {
        self.appeler(1, methode, url, corps).await
    }

    async fn lier(&self, compte: u8) -> (StatusCode, Value) {
        let corps = json!({ "token": JETON, "drive_id": DRIVE });
        self.appeler(compte, Method::PUT, "/v1/kdrive", Some(corps))
            .await
    }

    async fn joindre(&self, compte: u8, fichier: i64) -> (StatusCode, Value) {
        let url = format!("/v1/drafts/{BROUILLON}/attachments/kdrive");
        let corps = json!({ "piece": PIECE, "fichier": fichier });
        self.appeler(compte, Method::POST, &url, Some(corps)).await
    }

    /// Pilote le kDrive de la fausse API.
    async fn piloter(&self, corps: Value) {
        let requete = axum::http::Request::builder()
            .method("PUT")
            .uri("/pilotage/kdrive")
            .header("content-type", "application/json")
            .body(axum::body::Body::from(corps.to_string()))
            .unwrap();
        let reponse = self.fausse.router().oneshot(requete).await.unwrap();
        assert_eq!(reponse.status(), StatusCode::NO_CONTENT);
    }

    /// Les fichiers du compte, sous le dossier des fichiers.
    fn fichiers(&self, compte: u8) -> Vec<String> {
        let dossier = self.app.db.fichiers().join(compte.to_string());
        std::fs::read_dir(dossier)
            .map(|entrees| {
                entrees
                    .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
                    .collect()
            })
            .unwrap_or_default()
    }

    /// Tous les fichiers gardés, tous comptes confondus.
    fn tous_les_fichiers(&self) -> Vec<std::path::PathBuf> {
        let mut trouves = Vec::new();
        let mut dossiers = vec![self.app.db.fichiers().to_path_buf()];
        while let Some(dossier) = dossiers.pop() {
            for entree in std::fs::read_dir(&dossier).into_iter().flatten().flatten() {
                let chemin = entree.path();
                if chemin.is_dir() {
                    dossiers.push(chemin);
                } else {
                    trouves.push(chemin);
                }
            }
        }
        trouves
    }
}

fn noms(page: &Value) -> Vec<&str> {
    page["elements"]
        .as_array()
        .expect("des éléments")
        .iter()
        .map(|e| e["nom"].as_str().unwrap())
        .collect()
}

#[tokio::test]
async fn sans_liaison_l_etat_le_dit_et_rien_ne_se_parcourt() {
    let banc = banc().await;
    let (statut, etat) = banc.alice(Method::GET, "/v1/kdrive", None).await;
    assert_eq!(
        (statut, etat),
        (StatusCode::OK, json!({ "active": true, "liaison": null }))
    );
    let (statut, refus) = banc.alice(Method::GET, "/v1/kdrive/files", None).await;
    assert_eq!(
        (statut, refus["code"].as_str()),
        (StatusCode::CONFLICT, Some("kdrive_non_lie"))
    );
    let (statut, _) = banc.joindre(1, 5).await;
    assert_eq!(statut, StatusCode::CONFLICT);
}

#[tokio::test]
async fn lie_parcourt_puis_delie_un_kdrive() {
    let banc = banc().await;
    let (statut, etat) = banc.lier(1).await;
    assert_eq!(statut, StatusCode::OK, "{etat}");
    assert_eq!(etat["active"], true);
    let liaison = &etat["liaison"];
    assert_eq!(
        (
            liaison["drive"].as_i64(),
            liaison["nom"].as_str(),
            liaison["etat"].as_str()
        ),
        (Some(DRIVE), Some("kDrive de la recette"), Some("pret"))
    );
    // Le lien porte l’instant de la liaison, en secondes.
    let maintenant = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64;
    assert!(
        liaison["lie_a"]
            .as_i64()
            .is_some_and(|t| (maintenant - 60..=maintenant).contains(&t)),
        "{liaison}"
    );
    // Le jeton est chiffré en base.
    let scelle: Vec<u8> = banc
        .app
        .db
        .reader()
        .unwrap()
        .query_row(
            "SELECT encrypted_token FROM kdrive_links WHERE account_id=1",
            [],
            |l| l.get(0),
        )
        .unwrap();
    assert!(!scelle.windows(JETON.len()).any(|w| w == JETON.as_bytes()));

    let (_, racine) = banc.alice(Method::GET, "/v1/kdrive/files", None).await;
    assert_eq!(noms(&racine), ["Archives", "Documents"]);
    let genres: Vec<_> = racine["elements"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["dossier"].as_bool())
        .collect();
    assert_eq!(genres, [Some(true), Some(true)]);
    let suite = racine["suite"].as_str().unwrap();
    let (_, fin) = banc
        .alice(
            Method::GET,
            &format!("/v1/kdrive/files?curseur={suite}"),
            None,
        )
        .await;
    assert_eq!(
        (noms(&fin), &fin["suite"]),
        (vec!["notes.txt"], &Value::Null)
    );
    let (_, documents) = banc
        .alice(Method::GET, "/v1/kdrive/files?dossier=2", None)
        .await;
    assert_eq!(
        documents["elements"][0],
        json!({ "id": 5, "nom": "devis-kdrive.pdf", "dossier": false,
                "taille": devis().len(), "media": "application/pdf", "signale": false })
    );
    assert_eq!(documents["elements"][1]["signale"], true);
    for url in ["/v1/kdrive/files?dossier=0", "/v1/kdrive/files?dossier=x"] {
        let (statut, _) = banc.alice(Method::GET, url, None).await;
        assert_eq!(statut, StatusCode::UNPROCESSABLE_ENTITY, "{url}");
    }

    let (statut, etat) = banc.alice(Method::DELETE, "/v1/kdrive", None).await;
    assert_eq!(
        (statut, etat),
        (StatusCode::OK, json!({ "active": true, "liaison": null }))
    );
    let (statut, _) = banc.alice(Method::GET, "/v1/kdrive/files", None).await;
    assert_eq!(statut, StatusCode::CONFLICT);
}

#[tokio::test]
async fn refuse_un_jeton_ou_un_kdrive_que_le_service_ne_reconnait_pas() {
    let banc = banc().await;
    for (corps, statut, code) in [
        (
            json!({ "token": "autre-jeton", "drive_id": DRIVE }),
            StatusCode::CONFLICT,
            "acces_revoque",
        ),
        (
            json!({ "token": JETON, "drive_id": DRIVE + 1 }),
            StatusCode::CONFLICT,
            "introuvable",
        ),
        (
            json!({ "token": JETON, "drive_id": 1 }),
            StatusCode::CONFLICT,
            "introuvable",
        ),
        (
            json!({ "token": "a b", "drive_id": DRIVE }),
            StatusCode::UNPROCESSABLE_ENTITY,
            "requete_invalide",
        ),
        (
            json!({ "token": JETON, "drive_id": 0 }),
            StatusCode::UNPROCESSABLE_ENTITY,
            "requete_invalide",
        ),
        (
            json!({ "jeton": JETON }),
            StatusCode::UNPROCESSABLE_ENTITY,
            "requete_invalide",
        ),
    ] {
        let (obtenu, refus) = banc
            .alice(Method::PUT, "/v1/kdrive", Some(corps.clone()))
            .await;
        assert_eq!(
            (obtenu, refus["code"].as_str()),
            (statut, Some(code)),
            "{corps}"
        );
    }
    // Rien n’est lié.
    let (_, etat) = banc.alice(Method::GET, "/v1/kdrive", None).await;
    assert_eq!(etat["liaison"], Value::Null);
}

#[tokio::test]
async fn joint_une_copie_figee_d_un_fichier_du_kdrive() {
    let banc = banc().await;
    banc.lier(1).await;
    // Le devis dépasse la limite des pièces : rien n’est téléchargé.
    let (statut, refus) = banc.joindre(1, 5).await;
    assert_eq!(
        (statut, refus["code"].as_str(), refus["taille_max"].as_u64()),
        (
            StatusCode::PAYLOAD_TOO_LARGE,
            Some("piece_trop_grosse"),
            Some(LIMITE)
        )
    );
    assert_eq!(banc.fausse.telechargements_kdrive(), 0);
    let (statut, piece) = banc.joindre(1, 4).await;
    assert_eq!(statut, StatusCode::CREATED, "{piece}");
    assert_eq!(
        piece,
        json!({ "id": PIECE, "nom": "notes.txt", "type": "text/plain",
                "taille": 16, "recu": 16, "etat": "complete" })
    );
    assert_eq!(banc.fausse.telechargements_kdrive(), 1);
    // Seule la pièce reste : le téléchargement provisoire est effacé.
    let fichiers = banc.fichiers(1);
    assert_eq!(fichiers.len(), 1, "{fichiers:?}");
    assert!(!fichiers[0].ends_with(".part"), "{fichiers:?}");
    let contenu = std::fs::read(banc.app.db.fichiers().join("1").join(&fichiers[0])).unwrap();
    assert_eq!(contenu, b"Notes du lundi.\n");
}

#[tokio::test]
async fn refuse_un_dossier_un_fichier_signale_ou_une_demande_invalide() {
    let banc = banc().await;
    banc.lier(1).await;
    for (fichier, code) in [
        (1, "fichier_invalide"),
        (2, "fichier_invalide"),
        (6, "fichier_signale"),
    ] {
        let (statut, refus) = banc.joindre(1, fichier).await;
        assert_eq!(
            (statut, refus["code"].as_str()),
            (StatusCode::UNPROCESSABLE_ENTITY, Some(code)),
            "{fichier}"
        );
    }
    let (statut, refus) = banc.joindre(1, 404).await;
    assert_eq!(
        (statut, refus["code"].as_str()),
        (StatusCode::CONFLICT, Some("introuvable"))
    );
    let url = format!("/v1/drafts/{BROUILLON}/attachments/kdrive");
    for corps in [
        json!({ "piece": "p", "fichier": 4 }),
        json!({ "piece": PIECE, "fichier": 0 }),
        json!({ "piece": PIECE }),
    ] {
        let (statut, refus) = banc.alice(Method::POST, &url, Some(corps.clone())).await;
        assert_eq!(
            (statut, refus["code"].as_str()),
            (StatusCode::UNPROCESSABLE_ENTITY, Some("requete_invalide")),
            "{corps}"
        );
    }
    // Un brouillon inconnu : le fichier téléchargé n’est gardé nulle part.
    let ailleurs = "/v1/drafts/00000000-0000-4000-8000-0000000000ff/attachments/kdrive";
    let corps = json!({ "piece": PIECE, "fichier": 4 });
    let (statut, refus) = banc.alice(Method::POST, ailleurs, Some(corps)).await;
    assert_eq!(
        (statut, refus["code"].as_str()),
        (StatusCode::NOT_FOUND, Some("brouillon_introuvable"))
    );
    let restes = banc.tous_les_fichiers();
    assert!(restes.is_empty(), "{restes:?}");
}

#[tokio::test]
async fn une_revocation_ou_une_panne_ne_touche_que_kdrive() {
    let banc = banc().await;
    banc.lier(1).await;
    banc.piloter(json!({ "revoque": true })).await;
    let (_, etat) = banc.alice(Method::GET, "/v1/kdrive", None).await;
    assert_eq!(etat["liaison"]["etat"], "revoque");
    let (statut, refus) = banc.alice(Method::GET, "/v1/kdrive/files", None).await;
    assert_eq!(
        (statut, refus["code"].as_str()),
        (StatusCode::CONFLICT, Some("acces_revoque"))
    );
    let (statut, _) = banc.joindre(1, 4).await;
    assert_eq!(statut, StatusCode::CONFLICT);

    banc.piloter(json!({ "revoque": false, "panne": true }))
        .await;
    let (_, etat) = banc.alice(Method::GET, "/v1/kdrive", None).await;
    assert_eq!(etat["liaison"]["etat"], "indisponible");
    let (statut, refus) = banc.alice(Method::GET, "/v1/kdrive/files", None).await;
    assert_eq!(
        (statut, refus["code"].as_str()),
        (StatusCode::BAD_GATEWAY, Some("service_indisponible"))
    );
    // Le brouillon reste intact.
    let sujet: String = banc
        .app
        .db
        .reader()
        .unwrap()
        .query_row(
            "SELECT subject FROM drafts WHERE account_id=1 AND id=?1",
            [BROUILLON],
            |l| l.get(0),
        )
        .unwrap();
    assert_eq!(sujet, "Devis");
}

#[tokio::test]
async fn l_administration_desactive_kdrive_pour_toutes_les_boites() {
    let banc = banc().await;
    assert_eq!(banc.lier(1).await.0, StatusCode::OK);
    stockage::activer(&banc.app.db.writer().unwrap(), false).unwrap();
    let (_, etat) = banc.alice(Method::GET, "/v1/kdrive", None).await;
    assert_eq!(etat, json!({ "active": false, "liaison": null }));
    for (statut, refus) in [
        banc.lier(1).await,
        banc.alice(Method::GET, "/v1/kdrive/files", None).await,
        banc.joindre(1, 4).await,
    ] {
        assert_eq!(
            (statut, refus["code"].as_str()),
            (StatusCode::FORBIDDEN, Some("integration_desactivee"))
        );
    }
    // Délier reste permis.
    let (statut, _) = banc.alice(Method::DELETE, "/v1/kdrive", None).await;
    assert_eq!(statut, StatusCode::OK);
    stockage::activer(&banc.app.db.writer().unwrap(), true).unwrap();
    let (_, etat) = banc.alice(Method::GET, "/v1/kdrive", None).await;
    assert_eq!(etat, json!({ "active": true, "liaison": null }));
}

#[tokio::test]
async fn la_liaison_d_une_boite_ne_sert_pas_a_une_autre() {
    let banc = banc().await;
    banc.lier(1).await;
    let (_, etat) = banc.appeler(2, Method::GET, "/v1/kdrive", None).await;
    assert_eq!(etat["liaison"], Value::Null);
    let (statut, _) = banc.appeler(2, Method::GET, "/v1/kdrive/files", None).await;
    assert_eq!(statut, StatusCode::CONFLICT);
    let (statut, _) = banc.joindre(2, 4).await;
    assert_eq!(statut, StatusCode::CONFLICT);
    assert!(banc.fichiers(2).is_empty());
    // Un jeton scellé pour Alice ne s’ouvre pas pour Bob.
    banc.app
        .db
        .writer()
        .unwrap()
        .execute_batch(
            "INSERT INTO kdrive_links SELECT 2, drive_id, drive_name, encrypted_token, linked_at
             FROM kdrive_links WHERE account_id=1",
        )
        .unwrap();
    let (statut, _) = banc.appeler(2, Method::GET, "/v1/kdrive", None).await;
    assert_eq!(statut, StatusCode::SERVICE_UNAVAILABLE);
}

#[test]
fn ne_garde_que_le_type_d_un_media_bien_forme() {
    let long = |taille: usize| format!("application/{}", "x".repeat(taille - 12));
    assert_eq!(media_retenu(Some("text/plain".into())), "text/plain");
    assert_eq!(media_retenu(Some(long(127))), long(127));
    for refuse in [None, Some("binaire".into()), Some(long(128))] {
        assert_eq!(
            media_retenu(refuse.clone()),
            "application/octet-stream",
            "{refuse:?}"
        );
    }
}
