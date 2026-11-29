use tokio::net::TcpListener;

use super::{
    operations::{Banc, OPERATIONS, banc, messagerie, sans_autre_commande},
    *,
};

const A: &str = "0190a1b2-0000-7000-8000-0000000000d1";
const B: &str = "0190a1b2-0000-7000-8000-0000000000d2";
const DECISIONS: &str = "/api/v1/screener/decisions";
const CAISSE: &str = "/api/v1/screener/decisions?adresse=caisse%40recette.test";
const RECEPTION: &str = "/api/v1/views/reception";
const JUSTIFICATIFS: &str = "/api/v1/views/justificatifs";
const RECU: &str = "1-1-12";

// Depuis le rattachement, la caisse d’Alice alimente ses Justificatifs. Bob a pris
// une autre décision pour la même adresse.
async fn caisse() -> Result<(Banc, TcpListener), Error> {
    let (banc, listener) = banc().await?;
    banc.app.db.writer()?.execute_batch(
        "INSERT INTO sender_decisions(account_id,address,state,destination) VALUES
             (1,'caisse@recette.test','accepte','justificatifs'),
             (2,'caisse@recette.test','accepte','flux');
         INSERT INTO messages(account_id,folder_id,uidvalidity,uid,thread_id,sender_address,subject,
             received_at,recipients,flags,size,has_attachments,snippet) VALUES
             (1,1,1,12,'1/recu','caisse@recette.test','Reçu',110,'{}','[]',5,0,''),
             (1,1,1,13,'1/suivant','caisse@recette.test','Reçu suivant',111,'{}','[]',5,0,'');",
    )?;
    Ok((banc, listener))
}

// Fil et lettre de chaque ligne de la page, dans l’ordre servi.
fn lignes(page: &Value) -> Vec<(&str, &str)> {
    ["nouveaux", "deja_vus"]
        .iter()
        .flat_map(|section| page[*section].as_array().unwrap())
        .map(|fil| {
            (
                fil["id"].as_str().unwrap(),
                fil["message"].as_str().unwrap(),
            )
        })
        .collect()
}

#[tokio::test]
async fn classe_un_recu_en_reception_sans_changer_la_regle_de_sa_caisse() -> Result<(), Error> {
    let (banc, listener) = caisse().await?;
    let (pair, _suivi) = messagerie(listener, Vec::new());
    let recus = banc.lire(JUSTIFICATIFS).await;
    // Chaque ligne désigne la lettre qu’elle montre.
    assert_eq!(lignes(&recus), [("1/suivant", "1-1-13"), ("1/recu", RECU)]);
    assert_eq!(recus["total"], 2);
    assert_eq!(
        recus["compteurs"],
        json!({"reception": 1, "flux": 0, "justificatifs": 2})
    );

    let classe = banc
        .envoyer(
            OPERATIONS,
            json!({"id": A, "type": "changer_destination", "cibles": [RECU], "vers": "reception"}),
        )
        .await;
    assert_eq!(classe.status, StatusCode::OK);
    assert_eq!(classe.body["etat"], "confirmee");
    assert_eq!(
        classe.body["resultats"],
        json!([{"id": RECU, "etat": "confirme"}])
    );
    assert_eq!(banc.etat(A).await, classe.body);

    // La Réception gagne le reçu, les Justificatifs gardent le suivant.
    let reception = banc.lire(RECEPTION).await;
    assert_eq!(lignes(&reception), [("1/recu", RECU), ("1/fil", "1-1-3")]);
    assert_eq!(
        reception["compteurs"],
        json!({"reception": 2, "flux": 0, "justificatifs": 1})
    );
    assert_eq!(reception["revision"], classe.body["revision"]);
    let restants = banc.lire(JUSTIFICATIFS).await;
    assert_eq!(lignes(&restants), [("1/suivant", "1-1-13")]);
    assert_eq!(restants["total"], 1);
    // La décision prise pour la caisse n’a pas bougé.
    let decision = banc.lire(CAISSE).await;
    assert_eq!(decision["destination"], "justificatifs");
    assert_eq!(decision["revision"], 1);

    // Sans destination, ou vers une liste inconnue, rien n’est enregistré.
    for corps in [
        json!({"id": B, "type": "changer_destination", "cibles": ["1-1-13"]}),
        json!({"id": B, "type": "changer_destination", "cibles": ["1-1-13"], "vers": "corbeille"}),
    ] {
        let refusee = banc.envoyer(OPERATIONS, corps.clone()).await;
        assert!(refusee.status.is_client_error(), "{corps}");
        assert_eq!(refusee.body["code"], "operation_invalide", "{corps}");
    }
    assert_eq!(banc.etat(B).await["code"], "operation_introuvable");
    assert_eq!(
        lignes(&banc.lire(JUSTIFICATIFS).await),
        [("1/suivant", "1-1-13")]
    );
    sans_autre_commande(pair).await
}

#[tokio::test]
async fn le_choix_pour_les_prochains_messages_modifie_la_decision_a_sa_revision()
-> Result<(), Error> {
    let (banc, listener) = caisse().await?;
    let (pair, _suivi) = messagerie(listener, Vec::new());
    // La décision lue est celle du compte ouvert, pas celle de Bob.
    let decision = banc.lire(CAISSE).await;
    assert_eq!(
        (
            &decision["adresse"],
            &decision["etat"],
            &decision["destination"]
        ),
        (
            &json!("caisse@recette.test"),
            &json!("accepte"),
            &json!("justificatifs")
        )
    );
    let choisir = |revision: i64| {
        banc.envoyer(
            DECISIONS,
            json!({"adresse": "caisse@recette.test", "decision": "accepte",
                   "destination": "reception", "revision_attendue": revision}),
        )
    };
    let enregistree = choisir(decision["revision"].as_i64().unwrap()).await;
    assert_eq!(enregistree.status, StatusCode::OK);
    assert_eq!(enregistree.body["decision"]["destination"], "reception");
    assert_eq!(banc.lire(CAISSE).await["revision"], 2);
    // Les reçus sans destination propre suivent la nouvelle règle.
    assert_eq!(
        lignes(&banc.lire(RECEPTION).await),
        [
            ("1/suivant", "1-1-13"),
            ("1/recu", RECU),
            ("1/fil", "1-1-3")
        ]
    );
    assert_eq!(banc.lire(JUSTIFICATIFS).await["total"], 0);

    // Une révision dépassée ne change rien et rend la décision en vigueur.
    let depassee = choisir(1).await;
    assert_eq!(depassee.status, StatusCode::CONFLICT);
    assert_eq!(depassee.body["decision"]["revision"], 2);

    // Adresse sans décision, adresse illisible : rien à lire.
    let inconnue = banc
        .lire("/api/v1/screener/decisions?adresse=personne%40recette.test")
        .await;
    assert_eq!(inconnue["code"], "expediteur_introuvable");
    let illisible = banc
        .lire("/api/v1/screener/decisions?adresse=sans-arobase")
        .await;
    assert_eq!(illisible["code"], "tri_invalide");
    sans_autre_commande(pair).await
}
