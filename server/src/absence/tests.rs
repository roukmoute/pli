use axum::{
    Router,
    http::{Method, StatusCode},
};
use ring::digest::{SHA256, digest};
use rusqlite::params;
use serde_json::{Value, json};
use tokio::{net::TcpListener, task::JoinHandle};

use super::{Absences, expediteur, router};
use crate::{
    infomaniak_api::{Absence, AdresseValidee, Api, fausse::Droit, fausse::FausseApi},
    regles::{self, Regles},
    session::SessionConfig,
    test_support::{BOITES_DE_TEST, TestApp, appeler},
};

const JETON: &str = "jeton-api-de-test";
const HEBERGEMENT: i64 = 4242;
const REPONSE: &str = "/v1/auto-reply";
const REDIRECTION: &str = "/v1/forwarding";

struct Banc {
    _app: TestApp,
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

/// Alice (compte 1) et Bob (compte 2) devant la fausse API ; l’écran des règles confie le
/// jeton que l’absence et la redirection réutilisent.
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
    let api = Api::new(&url, true).unwrap();
    let routeur = router(Absences::new(api.clone(), cle()))
        .merge(regles::router(Regles::new(api, cle())))
        .with_state(app.db.clone());
    Banc {
        _app: app,
        routeur,
        fausse,
        url,
        service,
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

    async fn confier(&self, compte: u8) {
        let corps = json!({ "token": JETON, "mail_hosting_id": HEBERGEMENT });
        let (statut, _) = self
            .appeler(compte, Method::PUT, "/v1/rules/access", Some(corps))
            .await;
        assert_eq!(statut, StatusCode::OK);
    }

    /// Un modèle actif réglé chez l’hébergeur, hors de Pli.
    async fn chez_l_hebergeur(&self, nom: &str, message: &str, actif: bool) -> i64 {
        let api = Api::new(&self.url, true).unwrap();
        let boite = api.boite(HEBERGEMENT, "alice", JETON);
        let absence = Absence {
            message: message.into(),
            debut: None,
            fin: None,
        };
        let id = boite.creer_repondeur(nom, &absence, 7002).await.unwrap();
        if actif {
            boite.activer_repondeur(id, &absence).await.unwrap();
        }
        id
    }
}

fn reponse(message: &str, debut: Option<i64>, fin: Option<i64>) -> Option<Value> {
    Some(json!({ "message": message, "debut": debut, "fin": fin }))
}

#[tokio::test]
async fn sans_jeton_chaque_fonction_attend_un_acces() {
    let banc = banc().await;
    for (url, cle, corps) in [
        (REPONSE, "reponse", json!({ "message": "Absent." })),
        (
            REDIRECTION,
            "redirection",
            json!({ "adresses": ["bob@exemple.test"], "garder_copie": true }),
        ),
    ] {
        let (statut, etat) = banc.alice(Method::GET, url, None).await;
        assert_eq!(statut, StatusCode::OK, "{url}");
        assert_eq!(
            etat,
            json!({ "acces": false, "relu": false, cle: null }),
            "{url}"
        );
        for (methode, corps) in [(Method::PUT, Some(corps)), (Method::DELETE, None)] {
            let (statut, etat) = banc.alice(methode, url, corps).await;
            assert_eq!(statut, StatusCode::CONFLICT, "{url}");
            assert_eq!(
                (etat["code"].as_str(), etat["acces"].as_bool()),
                (Some("acces_absent"), Some(false)),
                "{url}"
            );
        }
    }
}

#[tokio::test]
async fn active_relit_puis_arrete_la_reponse_d_absence() {
    let banc = banc().await;
    banc.confier(1).await;
    let (statut, etat) = banc.alice(Method::GET, REPONSE, None).await;
    assert_eq!(statut, StatusCode::OK);
    assert_eq!(
        etat,
        json!({ "acces": true, "relu": true, "reponse": null })
    );
    let demande = json!({
        "message": "  Je reviens lundi.  ",
        "debut": 1_800_000_000,
        "fin": 1_800_600_000,
    });
    let (statut, etat) = banc.alice(Method::PUT, REPONSE, Some(demande)).await;
    assert_eq!(statut, StatusCode::OK, "{etat}");
    assert_eq!(etat["reponse"]["nom"], "Absence (Pli)");
    let mut lue = etat["reponse"].clone();
    lue.as_object_mut().unwrap().remove("nom");
    assert_eq!(
        Some(lue),
        reponse(
            "Je reviens lundi.",
            Some(1_800_000_000),
            Some(1_800_600_000)
        )
    );
    // Sans modèle à reprendre, Pli l’envoie depuis l’adresse du compte, lue avec les
    // signatures.
    let modeles = banc.fausse.repondeurs("alice");
    assert_eq!(modeles.len(), 1);
    assert_eq!(
        (modeles[0].reply_from_id, modeles[0].is_active),
        (7001, true)
    );
    assert_eq!(banc.fausse.lectures_signatures(), 1);

    // Une nouvelle demande reprend le même modèle ; la borne omise s’efface.
    let demande = json!({ "message": "En congés.", "fin": 1_800_700_000 });
    let (_, etat) = banc.alice(Method::PUT, REPONSE, Some(demande)).await;
    assert_eq!(etat["reponse"]["debut"], Value::Null, "{etat}");
    assert_eq!(etat["reponse"]["fin"], 1_800_700_000);
    assert_eq!(banc.fausse.repondeurs("alice").len(), 1);

    let (statut, etat) = banc.alice(Method::DELETE, REPONSE, None).await;
    assert_eq!(statut, StatusCode::OK);
    assert_eq!(etat["reponse"], Value::Null);
    assert!(!banc.fausse.repondeurs("alice")[0].is_active);
    // Arrêter sans réponse active ne change rien.
    let (statut, _) = banc.alice(Method::DELETE, REPONSE, None).await;
    assert_eq!(statut, StatusCode::OK);
    // Réactivée, la réponse reprend le modèle de Pli plutôt que d’en créer un autre.
    let demande = json!({ "message": "De nouveau absent." });
    banc.alice(Method::PUT, REPONSE, Some(demande)).await;
    let modeles = banc.fausse.repondeurs("alice");
    assert_eq!((modeles.len(), modeles[0].is_active), (1, true));
}

#[tokio::test]
async fn reprend_le_modele_actif_regle_chez_l_hebergeur() {
    let banc = banc().await;
    banc.confier(1).await;
    banc.chez_l_hebergeur("Brouillon", "Ancien texte.", false)
        .await;
    let conges = banc.chez_l_hebergeur("Congés", "En congés.", true).await;
    let (_, etat) = banc.alice(Method::GET, REPONSE, None).await;
    assert_eq!(etat["reponse"]["nom"], "Congés");
    let demande = json!({ "message": "En congés jusqu’au 2." });
    let (_, etat) = banc.alice(Method::PUT, REPONSE, Some(demande)).await;
    assert_eq!(
        (
            etat["reponse"]["nom"].as_str(),
            etat["reponse"]["message"].as_str()
        ),
        (Some("Congés"), Some("En congés jusqu’au 2."))
    );
    let modeles = banc.fausse.repondeurs("alice");
    assert_eq!(modeles.len(), 2);
    assert_eq!(
        modeles.iter().find(|m| m.is_active).map(|m| m.id),
        Some(conges)
    );
}

#[tokio::test]
async fn cree_son_modele_avec_les_adresses_d_un_modele_existant() {
    let banc = banc().await;
    banc.confier(1).await;
    banc.chez_l_hebergeur("Brouillon", "Ancien texte.", false)
        .await;
    let demande = json!({ "message": "Absent." });
    let (_, etat) = banc.alice(Method::PUT, REPONSE, Some(demande)).await;
    assert_eq!(etat["reponse"]["nom"], "Absence (Pli)");
    // Les modèles listés portent déjà les adresses validées : nulle lecture des signatures.
    assert_eq!(banc.fausse.lectures_signatures(), 0);
    let cree = banc
        .fausse
        .repondeurs("alice")
        .into_iter()
        .find(|m| m.name == "Absence (Pli)")
        .unwrap();
    assert_eq!((cree.reply_from_id, cree.is_active), (7001, true));
}

#[tokio::test]
async fn redirige_avec_ou_sans_copie_puis_arrete() {
    let banc = banc().await;
    banc.confier(1).await;
    let (_, etat) = banc.alice(Method::GET, REDIRECTION, None).await;
    assert_eq!(
        etat,
        json!({ "acces": true, "relu": true, "redirection": null })
    );
    let demande = json!({
        "adresses": [" bob@exemple.test ", "BOB@exemple.test", "carole@exemple.test"],
        "garder_copie": false,
    });
    let (statut, etat) = banc.alice(Method::PUT, REDIRECTION, Some(demande)).await;
    assert_eq!(statut, StatusCode::OK, "{etat}");
    assert_eq!(
        etat["redirection"],
        json!({ "adresses": ["bob@exemple.test", "carole@exemple.test"], "garder_copie": false })
    );
    let transfert = banc.fausse.transfert("alice");
    assert!(transfert.actif && transfert.sans_copie);
    let demande = json!({ "adresses": ["bob@exemple.test"], "garder_copie": true });
    let (_, etat) = banc.alice(Method::PUT, REDIRECTION, Some(demande)).await;
    assert_eq!(
        etat["redirection"],
        json!({ "adresses": ["bob@exemple.test"], "garder_copie": true })
    );
    let (statut, etat) = banc.alice(Method::DELETE, REDIRECTION, None).await;
    assert_eq!(statut, StatusCode::OK);
    assert_eq!(etat["redirection"], Value::Null);
    assert!(!banc.fausse.transfert("alice").actif);
    // La redirection ne touche pas la réponse d’absence.
    assert!(banc.fausse.repondeurs("alice").is_empty());
}

#[tokio::test]
async fn refuse_une_demande_invalide_sans_rien_ecrire() {
    let banc = banc().await;
    banc.confier(1).await;
    let long = "a".repeat(65_537);
    for corps in [
        json!({ "message": " " }),
        json!({ "message": long }),
        json!({ "message": "Absent.", "debut": 20, "fin": 10 }),
        json!({ "message": "Absent.", "debut": 10, "fin": 10 }),
        json!({ "message": "Absent.", "debut": -1 }),
        json!({ "message": "Absent.", "fin": -1 }),
        json!({ "texte": "Absent." }),
    ] {
        let (statut, refus) = banc.alice(Method::PUT, REPONSE, Some(corps.clone())).await;
        assert_eq!(
            (statut, refus["code"].as_str()),
            (StatusCode::UNPROCESSABLE_ENTITY, Some("requete_invalide")),
            "{corps}"
        );
    }
    // À la limite, la réponse passe.
    let juste = "a".repeat(65_536);
    let (statut, _) = banc
        .alice(
            Method::PUT,
            REPONSE,
            Some(json!({ "message": juste, "debut": 0, "fin": 1 })),
        )
        .await;
    assert_eq!(statut, StatusCode::OK);
    let cent_une: Vec<String> = (0..101).map(|n| format!("n{n}@exemple.test")).collect();
    let cent = &cent_une[..100];
    for adresses in [
        json!([]),
        json!(["bob"]),
        json!(["@exemple.test"]),
        json!(["bob@exemple"]),
        json!(["bob @exemple.test"]),
        json!(["ALICE@recette.test"]),
        json!([format!("{}@exemple.test", "b".repeat(250))]),
        json!(cent_une),
    ] {
        let corps = json!({ "adresses": adresses, "garder_copie": true });
        let (statut, refus) = banc
            .alice(Method::PUT, REDIRECTION, Some(corps.clone()))
            .await;
        assert_eq!(
            (statut, refus["code"].as_str()),
            (StatusCode::UNPROCESSABLE_ENTITY, Some("requete_invalide")),
            "{corps}"
        );
    }
    let (statut, _) = banc
        .alice(
            Method::PUT,
            REDIRECTION,
            Some(json!({ "adresses": ["bob@exemple.test"] })),
        )
        .await;
    assert_eq!(statut, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(!banc.fausse.transfert("alice").actif);
    // Cent adresses, et une adresse de 254 octets, passent.
    let corps = json!({ "adresses": cent, "garder_copie": true });
    let (statut, etat) = banc.alice(Method::PUT, REDIRECTION, Some(corps)).await;
    assert_eq!(statut, StatusCode::OK, "{etat}");
    let longue = format!("{}@exemple.test", "b".repeat(241));
    assert_eq!(longue.len(), 254);
    let corps = json!({ "adresses": [longue], "garder_copie": true });
    let (statut, _) = banc.alice(Method::PUT, REDIRECTION, Some(corps)).await;
    assert_eq!(statut, StatusCode::OK);
}

#[tokio::test]
async fn un_droit_manquant_nomme_sa_fonction_et_laisse_l_autre_libre() {
    let banc = banc().await;
    banc.confier(1).await;
    banc.fausse.accorder_droit(Droit::Repondeurs, false);
    let (statut, refus) = banc
        .alice(Method::PUT, REPONSE, Some(json!({ "message": "Absent." })))
        .await;
    assert_eq!(statut, StatusCode::FORBIDDEN);
    assert_eq!(refus["code"], "droit_manquant");
    let message = refus["message"].as_str().unwrap();
    assert!(
        message.contains("réponse d’absence") && message.contains("« Gérer les répondeurs »"),
        "{message}"
    );
    // L’état relu accompagne le refus.
    assert_eq!(
        (&refus["relu"], &refus["reponse"]),
        (&json!(true), &Value::Null)
    );
    // La redirection garde son propre droit.
    let demande = json!({ "adresses": ["bob@exemple.test"], "garder_copie": true });
    let (statut, _) = banc
        .alice(Method::PUT, REDIRECTION, Some(demande.clone()))
        .await;
    assert_eq!(statut, StatusCode::OK);

    banc.fausse.accorder_droit(Droit::Repondeurs, true);
    banc.fausse.accorder_droit(Droit::Redirections, false);
    let (statut, refus) = banc.alice(Method::DELETE, REDIRECTION, None).await;
    assert_eq!(statut, StatusCode::FORBIDDEN);
    let message = refus["message"].as_str().unwrap();
    assert!(
        message.contains("redirection") && message.contains("« Gérer les redirections »"),
        "{message}"
    );
    // La redirection relue reste celle de l’hébergeur.
    assert_eq!(
        refus["redirection"],
        json!({ "adresses": ["bob@exemple.test"], "garder_copie": true })
    );
    let (statut, _) = banc
        .alice(Method::PUT, REPONSE, Some(json!({ "message": "Absent." })))
        .await;
    assert_eq!(statut, StatusCode::OK);
}

#[tokio::test]
async fn nomme_un_jeton_refuse_ou_un_hebergeur_indisponible() {
    let mut banc = banc().await;
    let corps = json!({ "token": "jeton-inconnu", "mail_hosting_id": HEBERGEMENT });
    banc.alice(Method::PUT, "/v1/rules/access", Some(corps))
        .await;
    let (statut, refus) = banc.alice(Method::GET, REDIRECTION, None).await;
    assert_eq!(
        (statut, refus["code"].as_str(), &refus["relu"]),
        (StatusCode::CONFLICT, Some("jeton_refuse"), &json!(false))
    );
    // Un Service Mail inconnu, sans modèle ni adresse.
    let corps = json!({ "token": JETON, "mail_hosting_id": 7 });
    banc.alice(Method::PUT, "/v1/rules/access", Some(corps))
        .await;
    let (statut, refus) = banc.alice(Method::GET, REPONSE, None).await;
    assert_eq!(
        (statut, refus["code"].as_str()),
        (StatusCode::CONFLICT, Some("introuvable"))
    );
    banc.confier(1).await;
    banc.service.abort();
    let _ = (&mut banc.service).await;
    let (statut, refus) = banc.alice(Method::GET, REPONSE, None).await;
    assert_eq!(
        (statut, refus["code"].as_str(), &refus["reponse"]),
        (
            StatusCode::BAD_GATEWAY,
            Some("hebergeur_indisponible"),
            &Value::Null
        )
    );
}

#[tokio::test]
async fn chaque_boite_garde_ses_reglages() {
    let banc = banc().await;
    banc.confier(2).await;
    let (statut, etat) = banc
        .appeler(
            2,
            Method::PUT,
            REPONSE,
            Some(json!({ "message": "Absent." })),
        )
        .await;
    assert_eq!(statut, StatusCode::OK, "{etat}");
    assert_eq!(banc.fausse.repondeurs("bob")[0].reply_from_id, 7001);
    // Alice n’a rien de Bob.
    banc.confier(1).await;
    let (_, etat) = banc.alice(Method::GET, REPONSE, None).await;
    assert_eq!(etat["reponse"], Value::Null);
}

#[test]
fn envoie_la_reponse_depuis_l_adresse_du_compte_sinon_depuis_celle_de_la_boite() {
    let adresse = |id: i64, email: &str, compte: bool| AdresseValidee {
        id,
        email: email.into(),
        is_account: compte,
    };
    let alias = adresse(2, "alias.alice@recette.test", false);
    let boite = adresse(1, "boite@recette.test", true);
    let compte = adresse(3, "Alice@Recette.test", false);
    assert_eq!(
        expediteur(
            &[alias.clone(), boite.clone(), compte],
            "alice@recette.test"
        ),
        Some(3)
    );
    assert_eq!(
        expediteur(&[alias.clone(), boite], "alice@recette.test"),
        Some(1)
    );
    assert_eq!(expediteur(&[alias], "alice@recette.test"), None);
}
