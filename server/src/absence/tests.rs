use axum::{
    Router,
    http::{Method, StatusCode},
};
use serde_json::{Value, json};
use tokio::{net::TcpListener, task::JoinHandle};

use super::{Absences, router};
use crate::{
    infomaniak_api::{Api, fausse::Droit, fausse::FausseApi},
    regles::{self, Regles},
    test_support::{TestApp, alice_et_bob, appeler, cle_de_session},
};

const JETON: &str = "jeton-api-de-test";
const HEBERGEMENT: i64 = 4242;
const REPONSE: &str = "/v1/auto-reply";
const REDIRECTION: &str = "/v1/forwarding";

struct Banc {
    app: TestApp,
    routeur: Router,
    fausse: FausseApi,
    service: JoinHandle<()>,
}

/// Alice (compte 1) et Bob (compte 2) devant la fausse API ; l’écran des règles confie le
/// jeton que la redirection réutilise.
async fn banc() -> Banc {
    let fausse = FausseApi::new(JETON, HEBERGEMENT);
    let ecoute = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let url = format!("http://{}", ecoute.local_addr().unwrap());
    let routeur_fausse = fausse.router();
    let service = tokio::spawn(async move {
        axum::serve(ecoute, routeur_fausse).await.unwrap();
    });
    let app = alice_et_bob();
    let api = Api::new(&url, true).unwrap();
    let routeur = router(Absences::new(api.clone(), cle_de_session()))
        .merge(regles::router(Regles::new(api, cle_de_session())))
        .with_state(app.db.clone());
    Banc {
        app,
        routeur,
        fausse,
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
}

#[tokio::test]
async fn sans_jeton_la_redirection_seule_attend_un_acces() {
    let banc = banc().await;
    let (statut, etat) = banc.alice(Method::GET, REDIRECTION, None).await;
    assert_eq!(statut, StatusCode::OK);
    assert_eq!(etat, json!({"acces":false,"relu":false,"redirection":null}));
    let corps = json!({"adresses":["bob@exemple.test"],"garder_copie":true});
    for (methode, corps) in [(Method::PUT, Some(corps)), (Method::DELETE, None)] {
        let (statut, refus) = banc.alice(methode, REDIRECTION, corps).await;
        assert_eq!(statut, StatusCode::CONFLICT);
        assert_eq!(refus["code"], "acces_absent");
    }
}

#[tokio::test]
async fn sans_jeton_le_reglage_reste_local_et_survit_a_l_arret() {
    let banc = banc().await;
    let lire = || banc.alice(Method::GET, REPONSE, None);
    assert_eq!(
        lire().await.1,
        json!({"acces":true,"relu":true,"reponse":null})
    );
    let mut r =
        json!({"message":"De retour lundi.","debut":2,"fin":5,"active":false,"nouveaux":true});
    let (statut, etat) = banc.alice(Method::PUT, REPONSE, Some(r.clone())).await;
    assert_eq!(statut, StatusCode::OK);
    assert_eq!(etat["reponse"], r);
    assert_eq!(etat["reponse"]["active"], false);
    assert_eq!(etat["reponse"]["nouveaux"], true);
    r["active"] = json!(true);
    r["message"] = json!("De retour vendredi.");
    banc.alice(Method::PUT, REPONSE, Some(r.clone())).await;
    assert_eq!(lire().await.1["reponse"], r);
    assert_eq!(lire().await.1["reponse"]["active"], true);
    assert_eq!(
        banc.appeler(2, Method::GET, REPONSE, None).await.1["reponse"],
        Value::Null
    );
    r["active"] = json!(false);
    assert_eq!(
        banc.alice(Method::DELETE, REPONSE, None).await.1["reponse"],
        r
    );
    assert_eq!(lire().await.1["reponse"], r);
    assert_eq!(banc.fausse.lectures_signatures(), 0);
    assert!(banc.fausse.repondeurs("alice").is_empty());
}

#[tokio::test]
async fn arreter_annule_seulement_les_reponses_qui_ne_sont_pas_parties() -> Result<(), crate::Error>
{
    let banc = banc().await;
    let active = || {
        banc.alice(
            Method::PUT,
            REPONSE,
            Some(json!({"message":"De retour lundi."})),
        )
    };
    assert_eq!(active().await.0, StatusCode::OK);
    banc.app.db.writer()?.execute_batch(
        "WITH lettres(id, auto, etat, transmis) AS (VALUES ('a',1,'en_attente',0),('b',1,'tentative',0),
             ('c',1,'tentative',1),('d',0,'en_attente',0))
         INSERT INTO outbox(account_id,id,draft_id,draft_version,message_id,sender,recipients,
            blind_header,mime,attachments,automatic,state,data_sent)
         SELECT 1,id,id,1,id,'alice@recette.test','[]',x'',x'01','[]',auto,etat,transmis FROM lettres;"
    )?;
    let etats = || {
        banc.app.db.reader().unwrap().query_row(
            "SELECT group_concat(state, ',' ORDER BY id) FROM outbox",
            [],
            |ligne| ligne.get::<_, String>(0),
        )
    };
    assert_eq!(active().await.0, StatusCode::OK);
    assert_eq!(etats()?, "en_attente,tentative,tentative,en_attente");
    banc.alice(Method::DELETE, REPONSE, None).await;
    assert_eq!(etats()?, "annule,annule,tentative,en_attente");
    Ok(())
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
    assert_eq!(banc.fausse.lectures_signatures(), 0);
    assert!(banc.fausse.repondeurs("alice").is_empty());
}

#[tokio::test]
async fn une_redirection_desactivee_ou_sans_adresse_se_lit_absente() {
    let banc = banc().await;
    banc.confier(1).await;
    for (actif, adresses) in [(false, vec!["bob@exemple.test"]), (true, vec![])] {
        banc.fausse.poser_transfert("alice", actif, &adresses);
        let (_, etat) = banc.alice(Method::GET, REDIRECTION, None).await;
        assert_eq!(etat["redirection"], Value::Null, "{actif} {adresses:?}");
    }
}

#[tokio::test]
async fn refuse_une_demande_invalide_sans_rien_ecrire() {
    let banc = banc().await;
    banc.confier(1).await;
    let long = "a".repeat(65_537);
    for corps in [
        json!({ "message": " " }),
        json!({ "message": "a\0b" }),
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
    let (statut, reponse) = banc
        .alice(Method::PUT, REPONSE, Some(json!({ "message": "Absent." })))
        .await;
    assert_eq!(statut, StatusCode::OK);
    assert_eq!(
        reponse["reponse"],
        json!({"message":"Absent.","nouveaux":false,"active":true,"debut":null,"fin":null})
    );
    assert_eq!(banc.fausse.lectures_signatures(), 0);
    assert!(banc.fausse.repondeurs("alice").is_empty());
    // La redirection garde son propre droit.
    let demande = json!({ "adresses": ["bob@exemple.test"], "garder_copie": true });
    let (statut, _) = banc
        .alice(Method::PUT, REDIRECTION, Some(demande.clone()))
        .await;
    assert_eq!(statut, StatusCode::OK);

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
    let (statut, refus) = banc.alice(Method::GET, REDIRECTION, None).await;
    assert_eq!(
        (statut, refus["code"].as_str()),
        (StatusCode::CONFLICT, Some("introuvable"))
    );
    banc.confier(1).await;
    banc.service.abort();
    let _ = (&mut banc.service).await;
    let (statut, refus) = banc.alice(Method::GET, REDIRECTION, None).await;
    assert_eq!(
        (statut, refus["code"].as_str(), &refus["redirection"]),
        (
            StatusCode::BAD_GATEWAY,
            Some("hebergeur_indisponible"),
            &Value::Null
        )
    );
}
