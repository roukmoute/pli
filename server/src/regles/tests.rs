use std::{fs, path::Path};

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
use tokio::{net::TcpListener, task::JoinHandle};
use tower::ServiceExt;

use super::{Regles, router};
use crate::{
    infomaniak_api::{Api, Filtre, fausse::FausseApi},
    session::SessionConfig,
    test_support::{BOITES_DE_TEST, TestApp},
};

const JETON: &str = "jeton-api-de-test";
const HEBERGEMENT: i64 = 4242;

struct Banc {
    app: TestApp,
    routeur: Router,
    fausse: FausseApi,
    url: String,
    service: JoinHandle<()>,
}

fn cle() -> Option<ring::aead::LessSafeKey> {
    SessionConfig::parse(Some(&"07".repeat(32)), "60")
        .unwrap()
        .key
}

/// Alice (compte 1) et Bob (compte 2), chacun avec sa session, devant la fausse API.
async fn banc() -> Banc {
    let fausse = FausseApi::new(JETON, HEBERGEMENT);
    let ecoute = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let url = format!("http://{}", ecoute.local_addr().unwrap());
    let routeur_fausse = fausse.router();
    let service = tokio::spawn(async move {
        axum::serve(ecoute, routeur_fausse).await.unwrap();
    });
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
    let regles = Regles::new(Api::new(&url, true).unwrap(), cle());
    let routeur = router(regles).with_state(app.db.clone());
    Banc {
        app,
        routeur,
        fausse,
        url,
        service,
    }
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

impl Banc {
    async fn alice(&self, methode: Method, url: &str, corps: Option<Value>) -> (StatusCode, Value) {
        appeler(&self.routeur, methode, url, 1, corps).await
    }

    async fn confier(&self, jeton: &str, hebergement: i64) -> (StatusCode, Value) {
        let corps = json!({ "token": jeton, "mail_hosting_id": hebergement });
        self.alice(Method::PUT, "/v1/rules/access", Some(corps))
            .await
    }

    /// Une écriture faite chez l’hébergeur, hors de Pli.
    async fn chez_l_hebergeur(&self, filtre: &Filtre) {
        let api = Api::new(&self.url, true).unwrap();
        api.boite(HEBERGEMENT, "alice", JETON)
            .creer(filtre)
            .await
            .unwrap();
    }
}

fn regle(nom: &str, propriete: &str, valeur: &str, dossier: &str) -> Filtre {
    serde_json::from_value(json!({
        "name": nom,
        "is_enabled": true,
        "has_all_of": true,
        "conditions": [{ "property": propriete, "operator": "contains", "value": valeur }],
        "actions": [{ "type": "move", "value": dossier }],
    }))
    .unwrap()
}

fn noms(etat: &Value) -> Vec<&str> {
    etat["regles"]
        .as_array()
        .expect("règles relues")
        .iter()
        .map(|r| r["name"].as_str().unwrap())
        .collect()
}

#[tokio::test]
async fn sans_jeton_l_ecran_est_vide_et_les_ecritures_attendent_un_acces() {
    let banc = banc().await;
    let (statut, etat) = banc.alice(Method::GET, "/v1/rules", None).await;
    assert_eq!(statut, StatusCode::OK);
    assert_eq!(
        etat,
        json!({ "hebergement": null, "regles": [], "relu_a": null })
    );
    let factures = json!(regle("Factures", "from", "factures@", "Factures"));
    let (statut, etat) = banc.alice(Method::POST, "/v1/rules", Some(factures)).await;
    assert_eq!(statut, StatusCode::CONFLICT);
    assert_eq!(etat["code"], "acces_absent");
    assert_eq!(etat["regles"], json!([]));
    assert!(banc.fausse.filtres("alice").is_empty());
}

fn fichiers_de_la_base(app: &TestApp) -> Vec<u8> {
    let dossier = app.db.fichiers().parent().unwrap().to_owned();
    let lire = |nom: &str| fs::read(Path::new(&dossier).join(nom)).unwrap_or_default();
    [lire("webmail.db"), lire("webmail.db-wal")].concat()
}

#[tokio::test]
async fn confie_le_jeton_chiffre_et_relit_les_regles_de_l_hebergeur() {
    let banc = banc().await;
    banc.chez_l_hebergeur(&regle("Factures", "from", "factures@", "Factures"))
        .await;
    let (statut, etat) = banc.confier(&format!("  {JETON} "), HEBERGEMENT).await;
    assert_eq!(statut, StatusCode::OK, "{etat}");
    assert_eq!(etat["hebergement"], HEBERGEMENT);
    assert_eq!(noms(&etat), ["Factures"]);
    assert!(etat["relu_a"].as_i64().unwrap() > 1_700_000_000);
    let base = fichiers_de_la_base(&banc.app);
    assert!(!base.is_empty());
    assert!(!base.windows(JETON.len()).any(|w| w == JETON.as_bytes()));
    // Bob ne voit ni l’accès ni les règles d’Alice.
    let (_, etat) = appeler(&banc.routeur, Method::GET, "/v1/rules", 2, None).await;
    assert_eq!(etat["hebergement"], Value::Null);
}

#[tokio::test]
async fn cree_reordonne_desactive_et_montre_l_ordre_et_l_etat_relus() {
    let banc = banc().await;
    banc.confier(JETON, HEBERGEMENT).await;
    let factures = regle("Factures", "from", "factures@", "Factures");
    let lettres = regle("Lettres", "subject", "lettre", "Lettres");
    banc.alice(Method::POST, "/v1/rules", Some(json!(factures)))
        .await;
    let (statut, etat) = banc
        .alice(Method::POST, "/v1/rules", Some(json!(lettres)))
        .await;
    assert_eq!(statut, StatusCode::OK, "{etat}");
    assert_eq!(noms(&etat), ["Factures", "Lettres"]);
    let ordre = json!({ "order": ["Lettres", "Factures"] });
    let (_, etat) = banc
        .alice(Method::PUT, "/v1/rules/order", Some(ordre))
        .await;
    assert_eq!(noms(&etat), ["Lettres", "Factures"]);
    let eteindre = json!({ "name": "Factures", "is_enabled": false });
    let (statut, etat) = banc
        .alice(Method::PUT, "/v1/rules/activation", Some(eteindre))
        .await;
    assert_eq!(statut, StatusCode::OK);
    assert_eq!(etat["regles"][1]["is_enabled"], false);
    assert_eq!(etat["regles"][0]["is_enabled"], true);
    let hote = banc.fausse.filtres("alice");
    assert_eq!(etat["regles"], json!(hote));

    let mut courrier = json!(regle("Courrier", "to", "lettres@", "Courrier"));
    courrier["old_name"] = json!("Lettres");
    courrier["has_all_of"] = json!(false);
    let (statut, etat) = banc.alice(Method::PATCH, "/v1/rules", Some(courrier)).await;
    assert_eq!(statut, StatusCode::OK, "{etat}");
    assert_eq!(noms(&etat), ["Courrier", "Factures"]);
    assert!(!banc.fausse.filtres("alice")[0].has_all_of);
    let (_, etat) = banc
        .alice(Method::DELETE, "/v1/rules?name=Courrier", None)
        .await;
    assert_eq!(noms(&etat), ["Factures"]);
    assert_eq!(etat["regles"], json!(banc.fausse.filtres("alice")));
    // La copie de lecture suit l’état relu.
    let (_, relu) = banc.alice(Method::GET, "/v1/rules", None).await;
    assert_eq!(relu["regles"], etat["regles"]);
}

#[tokio::test]
async fn un_refus_de_droit_est_explique_et_l_ecran_montre_l_etat_de_l_hebergeur() {
    let banc = banc().await;
    banc.confier(JETON, HEBERGEMENT).await;
    let factures = regle("Factures", "from", "factures@", "Factures");
    banc.alice(Method::POST, "/v1/rules", Some(json!(factures)))
        .await;
    // Une règle ajoutée chez l’hébergeur, puis le droit retiré.
    let banque = regle("Banque", "from", "banque@", "Banque");
    banc.chez_l_hebergeur(&banque).await;
    banc.fausse.accorder(false);
    let eteindre = json!({ "name": "Factures", "is_enabled": false });
    let (statut, etat) = banc
        .alice(Method::PUT, "/v1/rules/activation", Some(eteindre))
        .await;
    assert_eq!(statut, StatusCode::FORBIDDEN);
    assert_eq!(etat["code"], "droit_manquant");
    assert!(
        etat["message"]
            .as_str()
            .unwrap()
            .contains("« Gérer les règles »"),
        "{etat}"
    );
    assert_eq!(etat["regles"], json!([factures, banque]));
    assert_eq!(etat["hebergement"], HEBERGEMENT);
}

#[tokio::test]
async fn garde_la_derniere_copie_quand_l_hebergeur_ne_repond_plus() {
    let mut banc = banc().await;
    banc.confier(JETON, HEBERGEMENT).await;
    let factures = regle("Factures", "from", "factures@", "Factures");
    let (_, avant) = banc
        .alice(Method::POST, "/v1/rules", Some(json!(factures)))
        .await;
    banc.service.abort();
    let _ = (&mut banc.service).await;
    let lettres = regle("Lettres", "subject", "lettre", "Lettres");
    let (statut, etat) = banc
        .alice(Method::POST, "/v1/rules", Some(json!(lettres)))
        .await;
    assert_eq!(statut, StatusCode::BAD_GATEWAY);
    assert_eq!(etat["code"], "hebergeur_indisponible");
    assert_eq!(noms(&etat), ["Factures"]);
    assert_eq!(etat["relu_a"], avant["relu_a"]);
}

#[tokio::test]
async fn explique_un_jeton_refuse_un_service_inconnu_ou_une_regle_refusee() {
    let banc = banc().await;
    let (statut, etat) = banc.confier("autre-jeton", HEBERGEMENT).await;
    assert_eq!(statut, StatusCode::CONFLICT);
    assert_eq!(etat["code"], "jeton_refuse");
    // L’accès confié reste à remplacer.
    assert_eq!(etat["hebergement"], HEBERGEMENT);
    // Le plus petit numéro de Service Mail se confie, mais ce jeton ne le connaît pas.
    let (statut, etat) = banc.confier(JETON, 1).await;
    assert_eq!(statut, StatusCode::CONFLICT);
    assert_eq!(etat["code"], "introuvable");
    banc.confier(JETON, HEBERGEMENT).await;
    let factures = regle("Factures", "from", "factures@", "Factures");
    banc.alice(Method::POST, "/v1/rules", Some(json!(factures)))
        .await;
    let taille = regle("Taille", "taille", "10", "Gros");
    let (statut, etat) = banc
        .alice(Method::POST, "/v1/rules", Some(json!(taille)))
        .await;
    assert_eq!(statut, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(etat["code"], "regle_refusee");
    assert_eq!(noms(&etat), ["Factures"]);
}

#[tokio::test]
async fn refuse_une_requete_mal_formee() {
    let banc = banc().await;
    for (jeton, hebergement) in [
        ("", HEBERGEMENT),
        ("   ", HEBERGEMENT),
        ("deux mots", HEBERGEMENT),
        ("cloche\u{7}", HEBERGEMENT),
        (&"x".repeat(513), HEBERGEMENT),
        (JETON, 0),
    ] {
        let (statut, etat) = banc.confier(jeton, hebergement).await;
        assert_eq!(statut, StatusCode::UNPROCESSABLE_ENTITY, "{jeton}");
        assert_eq!(etat["code"], "requete_invalide");
    }
    // 512 octets passent la validation ; l’hébergeur ne connaît pas ce jeton.
    let (statut, _) = banc.confier(&"x".repeat(512), HEBERGEMENT).await;
    assert_eq!(statut, StatusCode::CONFLICT);
    banc.confier(JETON, HEBERGEMENT).await;
    for (methode, url, corps) in [
        (Method::PUT, "/v1/rules/access", json!({ "token": JETON })),
        (Method::POST, "/v1/rules", json!({ "name": "Sans état" })),
        (
            Method::PATCH,
            "/v1/rules",
            json!(regle("A", "from", "a", "A")),
        ),
        (Method::PUT, "/v1/rules/activation", json!({ "name": "A" })),
        (Method::PUT, "/v1/rules/order", json!({ "ordre": [] })),
        (Method::DELETE, "/v1/rules", json!({})),
    ] {
        let (statut, etat) = banc.alice(methode.clone(), url, Some(corps)).await;
        assert_eq!(statut, StatusCode::UNPROCESSABLE_ENTITY, "{methode} {url}");
        assert_eq!(etat["code"], "requete_invalide");
    }
}

#[tokio::test]
async fn oublier_le_jeton_efface_l_acces_et_la_copie_mais_pas_les_regles() {
    let banc = banc().await;
    banc.confier(JETON, HEBERGEMENT).await;
    let factures = regle("Factures", "from", "factures@", "Factures");
    banc.alice(Method::POST, "/v1/rules", Some(json!(factures)))
        .await;
    let (statut, etat) = banc.alice(Method::DELETE, "/v1/rules/access", None).await;
    assert_eq!(statut, StatusCode::OK);
    assert_eq!(
        etat,
        json!({ "hebergement": null, "regles": [], "relu_a": null })
    );
    let lignes: i64 = banc
        .app
        .db
        .reader()
        .unwrap()
        .query_row("SELECT count(*) FROM sorting_rules", [], |r| r.get(0))
        .unwrap();
    assert_eq!(lignes, 0);
    assert_eq!(banc.fausse.filtres("alice").len(), 1);
}

#[tokio::test]
async fn sans_cle_de_chiffrement_rien_ne_se_confie_ni_ne_se_lit() {
    let banc = banc().await;
    banc.confier(JETON, HEBERGEMENT).await;
    let sans_cle = router(Regles::new(Api::new(&banc.url, true).unwrap(), None))
        .with_state(banc.app.db.clone());
    let corps = json!({ "token": JETON, "mail_hosting_id": HEBERGEMENT });
    let (statut, _) = appeler(&sans_cle, Method::PUT, "/v1/rules/access", 1, Some(corps)).await;
    assert_eq!(statut, StatusCode::SERVICE_UNAVAILABLE);
    let (statut, _) = appeler(&sans_cle, Method::GET, "/v1/rules", 1, None).await;
    assert_eq!(statut, StatusCode::SERVICE_UNAVAILABLE);
    // Un jeton scellé pour une autre boîte ne s’ouvre pas pour celle-ci.
    banc.app
        .db
        .writer()
        .unwrap()
        .execute_batch(
            "INSERT INTO sorting_rules(account_id,mail_hosting_id,encrypted_token)
             SELECT 2,mail_hosting_id,encrypted_token FROM sorting_rules WHERE account_id=1",
        )
        .unwrap();
    let (statut, _) = appeler(&banc.routeur, Method::GET, "/v1/rules", 2, None).await;
    assert_eq!(statut, StatusCode::SERVICE_UNAVAILABLE);
}

#[tokio::test]
async fn journalise_le_refus_sans_jeton_ni_adresse() {
    let banc = banc().await;
    let journal = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let ecrivain = {
        let journal = journal.clone();
        move || Tampon(journal.clone())
    };
    // Avec un seul abonné local, un autre test qui atteint ce point de trace le premier le
    // ferait taire pour tous : un second abonné, muet, force l’examen de chacun.
    let muet = tracing::Dispatch::new(
        tracing_subscriber::fmt()
            .with_writer(std::io::sink)
            .finish(),
    );
    let _muet = tracing::dispatcher::set_default(&muet);
    let _abonnement = tracing::subscriber::set_default(
        tracing_subscriber::fmt()
            .with_writer(ecrivain)
            .with_ansi(false)
            .finish(),
    );
    banc.confier(JETON, HEBERGEMENT).await;
    banc.fausse.accorder(false);
    let factures = regle("Factures", "from", "factures@", "Factures");
    banc.alice(Method::POST, "/v1/rules", Some(json!(factures)))
        .await;
    let journal = String::from_utf8(journal.lock().unwrap().clone()).unwrap();
    assert!(journal.contains("Règles de tri refusées"), "{journal}");
    assert!(journal.contains("droit_manquant"), "{journal}");
    assert!(!journal.contains(JETON), "{journal}");
    assert!(!journal.contains("alice"), "{journal}");
}

struct Tampon(std::sync::Arc<std::sync::Mutex<Vec<u8>>>);

impl std::io::Write for Tampon {
    fn write(&mut self, octets: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(octets);
        Ok(octets.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}
