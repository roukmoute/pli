//! Réponse automatique et redirection d’une boîte, contre la fausse API.
use serde_json::{Value, json};
use tokio::net::TcpListener;

use super::{HEBERGEMENT, JETON, client, fausse, reponse, serveur_brut};
use crate::infomaniak_api::{Absence, Refus, drapeau, fausse::Droit};

fn absence(message: &str, debut: Option<i64>, fin: Option<i64>) -> Absence {
    Absence {
        message: message.into(),
        debut,
        fin,
    }
}

/// L’adresse de la boîte, dans la fausse API.
const COMPTE: i64 = 7001;

#[tokio::test]
async fn cree_active_puis_desactive_les_reponses_d_une_boite() {
    let (fausse, url) = fausse().await;
    let api = client(&url);
    let boite = api.boite(HEBERGEMENT, "alice", JETON);
    assert_eq!(boite.repondeurs().await, Ok(vec![]));
    // L’adresse de la boîte se distingue de son alias.
    let validees = boite.adresses_validees().await.unwrap();
    let comptes: Vec<_> = validees
        .iter()
        .map(|a| (a.id, a.email.as_str(), a.is_account))
        .collect();
    assert_eq!(
        comptes,
        [
            (7002, "alias.alice@recette.test", false),
            (COMPTE, "alice@recette.test", true)
        ]
    );

    let conges = absence(
        "Je suis en congés.",
        Some(1_800_000_000),
        Some(1_800_600_000),
    );
    let premier = boite
        .creer_repondeur("Congés", &conges, COMPTE)
        .await
        .unwrap();
    let lus = boite.repondeurs().await.unwrap();
    assert_eq!(lus.len(), 1);
    let lu = &lus[0];
    assert_eq!(
        (lu.id, lu.name.as_str(), lu.message.as_str(), lu.is_active),
        (premier, "Congés", "Je suis en congés.", false)
    );
    assert_eq!(
        (lu.started_at, lu.ended_at),
        (Some(1_800_000_000), Some(1_800_600_000))
    );
    assert_eq!(lu.valid_emails, validees);
    let garde = &fausse.repondeurs("alice")[0];
    assert_eq!((garde.reply_from_id, garde.is_recurrent), (COMPTE, false));

    // L’activation remplace le texte et efface la borne absente.
    let retour = absence("De retour lundi.", None, Some(1_800_700_000));
    boite.activer_repondeur(premier, &retour).await.unwrap();
    let lu = &boite.repondeurs().await.unwrap()[0];
    assert_eq!(
        (
            lu.is_active,
            lu.message.as_str(),
            lu.started_at,
            lu.ended_at
        ),
        (true, "De retour lundi.", None, Some(1_800_700_000))
    );
    // Activé par Pli, le modèle ne se répète pas chaque jour.
    assert!(!fausse.repondeurs("alice")[0].is_recurrent);
    // Un texte vide est refusé par l’hébergeur.
    assert_eq!(
        boite
            .activer_repondeur(premier, &absence("", None, None))
            .await,
        Err(Refus::Regle)
    );

    // Un seul modèle est actif à la fois.
    let formation = absence("En formation.", None, None);
    let second = boite
        .creer_repondeur("Formation", &formation, COMPTE)
        .await
        .unwrap();
    assert_ne!(second, premier);
    boite.activer_repondeur(second, &formation).await.unwrap();
    let actifs = |modeles: Vec<crate::infomaniak_api::Repondeur>| -> Vec<i64> {
        modeles
            .into_iter()
            .filter(|m| m.is_active)
            .map(|m| m.id)
            .collect()
    };
    assert_eq!(actifs(boite.repondeurs().await.unwrap()), [second]);
    boite.desactiver_repondeur(second).await.unwrap();
    assert_eq!(actifs(boite.repondeurs().await.unwrap()), Vec::<i64>::new());
    // Une autre boîte n’a aucun modèle.
    assert_eq!(
        api.boite(HEBERGEMENT, "bob", JETON).repondeurs().await,
        Ok(vec![])
    );
}

#[tokio::test]
async fn refuse_une_reponse_invalide_ou_sans_le_droit_des_repondeurs() {
    let (fausse, url) = fausse().await;
    let api = client(&url);
    let boite = api.boite(HEBERGEMENT, "alice", JETON);
    let absent = absence("Absent.", None, None);
    for (nom, refusee, expediteur) in [
        ("Inversée", absence("Absent.", Some(20), Some(10)), COMPTE),
        ("Vide", absence(" ", None, None), COMPTE),
        ("Ailleurs", absent.clone(), 99),
        (" ", absent.clone(), COMPTE),
    ] {
        assert_eq!(
            boite.creer_repondeur(nom, &refusee, expediteur).await,
            Err(Refus::Regle),
            "{nom}"
        );
    }
    assert_eq!(
        boite.activer_repondeur(404, &absent).await,
        Err(Refus::Introuvable)
    );
    let id = boite
        .creer_repondeur("Absence", &absent, COMPTE)
        .await
        .unwrap();
    // Une période inversée est refusée aussi à l’activation.
    assert_eq!(
        boite
            .activer_repondeur(id, &absence("Absent.", Some(20), Some(10)))
            .await,
        Err(Refus::Regle)
    );
    // Sans le droit des répondeurs, la lecture reste permise, l’écriture non.
    fausse.accorder_droit(Droit::Repondeurs, false);
    assert_eq!(
        boite.activer_repondeur(id, &absent).await,
        Err(Refus::Droit)
    );
    assert_eq!(boite.desactiver_repondeur(id).await, Err(Refus::Droit));
    assert_eq!(
        boite.creer_repondeur("Autre", &absent, COMPTE).await,
        Err(Refus::Droit)
    );
    assert_eq!(boite.repondeurs().await.map(|m| m.len()), Ok(1));
    // La redirection dépend de son propre droit.
    assert_eq!(
        boite.rediriger(&["bob@recette.test".into()], true).await,
        Ok(())
    );
    fausse.accorder_droit(Droit::Repondeurs, true);
    assert_eq!(boite.activer_repondeur(id, &absent).await, Ok(()));
}

#[tokio::test]
async fn redirige_avec_ou_sans_copie_puis_arrete() {
    let (fausse, url) = fausse().await;
    let api = client(&url);
    let boite = api.boite(HEBERGEMENT, "alice", JETON);
    let resume = |lue: crate::infomaniak_api::redirection::Redirection| {
        let adresses: Vec<String> = lue.adresses.into_iter().map(|c| c.email).collect();
        (lue.is_enabled, adresses, lue.has_dont_deliver)
    };
    assert_eq!(
        resume(boite.redirection().await.unwrap()),
        (false, vec![], false)
    );
    boite
        .rediriger(&["bob@recette.test".into()], true)
        .await
        .unwrap();
    assert_eq!(
        resume(boite.redirection().await.unwrap()),
        (true, vec!["bob@recette.test".into()], false)
    );
    let deux = ["bob@recette.test".into(), "carole@recette.test".into()];
    boite.rediriger(&deux, false).await.unwrap();
    assert_eq!(
        resume(boite.redirection().await.unwrap()),
        (true, deux.to_vec(), true)
    );
    // Le courrier indésirable garde son réglage : Pli n’y touche pas.
    assert!(!fausse.transfert("alice").indesirables);
    boite.arreter_redirection().await.unwrap();
    let arretee = resume(boite.redirection().await.unwrap());
    assert_eq!((arretee.0, arretee.1), (false, vec![]));
    // Aucune adresse, ou une adresse sans domaine : refus.
    assert_eq!(boite.rediriger(&[], true).await, Err(Refus::Regle));
    assert_eq!(
        boite.rediriger(&["bob".into()], true).await,
        Err(Refus::Regle)
    );
    // Sans le droit des redirections : refus ; la réponse automatique reste permise.
    fausse.accorder_droit(Droit::Redirections, false);
    assert_eq!(
        boite.rediriger(&["bob@recette.test".into()], true).await,
        Err(Refus::Droit)
    );
    assert_eq!(boite.arreter_redirection().await, Err(Refus::Droit));
    assert!(boite.redirection().await.is_ok());
    assert!(
        boite
            .creer_repondeur("Absence", &absence("Absent.", None, None), COMPTE)
            .await
            .is_ok()
    );
    // Une autre boîte n’est pas redirigée.
    fausse.accorder_droit(Droit::Redirections, true);
    boite
        .rediriger(&["bob@recette.test".into()], true)
        .await
        .unwrap();
    assert_eq!(
        resume(
            api.boite(HEBERGEMENT, "bob", JETON)
                .redirection()
                .await
                .unwrap()
        ),
        (false, vec![], false)
    );
}

#[test]
fn lit_un_drapeau_ecrit_en_booleen_en_nombre_ou_en_chaine() {
    let cas: [(Value, bool); 12] = [
        (json!(true), true),
        (json!(false), false),
        (json!(1), true),
        (json!(0), false),
        (json!(0.5), true),
        (json!("1"), true),
        (json!(" True "), true),
        (json!("true"), true),
        (json!("0"), false),
        (json!("oui"), false),
        (Value::Null, false),
        (json!(["oui"]), false),
    ];
    for (valeur, attendu) in cas {
        assert_eq!(drapeau(valeur.clone()).unwrap(), attendu, "{valeur}");
    }
}

#[tokio::test]
async fn lit_la_redirection_que_l_api_decrit_en_chaines() {
    let corps = br#"{"result":"success","data":{"is_enabled":"1","redirect_adresses":[{"email":"bob@recette.test","email_idn":"bob@recette.test"}],"has_dont_deliver":"true","has_forward_spam":"0"}}"#;
    let ecoute = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let url = format!("http://{}", ecoute.local_addr().unwrap());
    let requete = serveur_brut(ecoute, None, reponse("200 OK", corps));
    let lue = client(&url)
        .boite(1, "alice", JETON)
        .redirection()
        .await
        .unwrap();
    assert!(lue.is_enabled && lue.has_dont_deliver);
    assert_eq!(lue.adresses[0].email, "bob@recette.test");
    let requete = requete.await.unwrap();
    assert!(
        requete.starts_with(
            "GET /1/mail_hostings/1/mailboxes/alice/forwarding_addresses HTTP/1.1\r\n"
        ),
        "{requete}"
    );
}
