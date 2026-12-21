use axum::{
    body::{Body, to_bytes},
    http::{Request, StatusCode, header::COOKIE},
};
use ring::digest::{SHA256, digest};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use tower::ServiceExt;

use super::stockage::{self, Genre};
use crate::test_support::{BOITES_DE_TEST, TestApp};

const JOUR: i64 = 86_400;
/// Instant de référence des tests : les dates des lettres s’en déduisent.
const MAINTENANT: i64 = 1_800_000_000;
const RECUS: i64 = 1;
const ENVOYES: i64 = 4;
const CORBEILLE: i64 = 5;

fn boite() -> TestApp {
    let app = TestApp::new().unwrap();
    {
        let db = app.db.writer().unwrap();
        db.execute_batch(BOITES_DE_TEST).unwrap();
        db.execute_batch(
            "INSERT INTO folders(id,account_id,remote_path,role,uidvalidity,uidnext) VALUES
                 (4,1,'Sent','sent',1,10),(5,1,'Trash','trash',1,1);
             INSERT INTO sender_decisions(account_id,address,state,destination) VALUES
                 (1,'lettre@flux.test','accepte','flux'),
                 (1,'noa@exemple.test','accepte','reception'),
                 (1,'zoe@ailleurs.test','accepte','reception');",
        )
        .unwrap();
        db.execute(
            "INSERT INTO sessions VALUES(?1,1,unixepoch()+3600)",
            [digest(&SHA256, &[1u8; 32]).as_ref()],
        )
        .unwrap();
    }
    app
}

/// Lettre reçue ou envoyée il y a ce nombre de jours, dans le fil donné.
fn lettre(db: &Connection, dossier: i64, uid: i64, fil: &str, de: &str, jours: i64) {
    lettre_recue(db, dossier, uid, fil, de, MAINTENANT - jours * JOUR);
}

/// Une lettre reçue à l’instant Unix `recue`.
fn lettre_recue(db: &Connection, dossier: i64, uid: i64, fil: &str, de: &str, recue: i64) {
    db.execute(
        "INSERT INTO messages(account_id,folder_id,uidvalidity,uid,thread_id,sender_address,
         sender_name,subject,received_at,recipients,flags,size,has_attachments,snippet)
         VALUES(1,?1,1,?2,?3,?4,'Noa','Lettre '||?2,?5,'{}',?6,15,0,'Extrait')",
        params![dossier, uid, fil, de, recue, json!([r"\Seen"]).to_string()],
    )
    .unwrap();
}

fn regle(db: &Connection, genre: Genre, cible: &str, jours: u16) {
    stockage::regler(db, 1, genre, cible, Some(jours)).unwrap();
}

fn recycles(db: &Connection) -> Vec<String> {
    stockage::a_recycler(db, 1, MAINTENANT)
        .unwrap()
        .into_iter()
        .map(|(liste, fil)| format!("{liste}:{fil}"))
        .collect()
}

/// Opérations Corbeille de la boîte, avec la destination de chacune.
fn corbeilles(db: &Connection) -> Vec<String> {
    db.prepare("SELECT kind||':'||destination FROM operations WHERE account_id=1")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .map(Result::unwrap)
        .collect()
}

#[test]
fn la_migration_conserve_les_lectures_et_distribue_une_lettre_par_boite() {
    let mut db = Connection::open_in_memory().unwrap();
    crate::db::migrer_jusqu_a(&mut db, 55).unwrap();
    db.execute_batch(BOITES_DE_TEST).unwrap();
    db.execute("INSERT INTO recycling_presentations VALUES(1,1234567)", [])
        .unwrap();
    crate::db::migrer_jusqu_a(&mut db, 56).unwrap();
    let dates = || -> (i64, Option<i64>) {
        db.query_row(
            "SELECT received_at, read_at FROM recycling_presentations WHERE account_id=1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap()
    };
    assert_eq!(dates(), (1234567, Some(1234567)));
    // Relire la lettre après l’avoir remise parmi les nouvelles ne change jamais sa date d’arrivée.
    stockage::classer_presentation(&db, 1, stockage::ActionLettre::NonLue).unwrap();
    assert_eq!(dates(), (1234567, None));
    stockage::lire_presentation(&db, 1, MAINTENANT).unwrap();
    assert_eq!(dates(), (1234567, Some(MAINTENANT)));
    assert!(!stockage::lire(&db, 2).unwrap().presentation_lue);
    assert_eq!(
        db.query_row("SELECT count(*) FROM recycling_presentations", [], |r| {
            r.get::<_, i64>(0)
        })
        .unwrap(),
        2
    );
}

#[test]
fn les_suggestions_nomment_les_auteurs_de_la_derniere_lettre_de_cette_boite() {
    let app = boite();
    let db = app.db.writer().unwrap();
    lettre(&db, RECUS, 1, "premier", "noa@exemple.test", 9);
    lettre(&db, RECUS, 2, "second", "noa@exemple.test", 1);
    lettre(&db, RECUS, 3, "autre", "autre@exemple.test", 1);
    db.execute_batch(
        "UPDATE messages SET sender_name=' Nouvelle signature ' WHERE uid=2;
        UPDATE messages SET sender_name=NULL WHERE uid=3;",
    )
    .unwrap();
    let etat = stockage::lire(&db, 1).unwrap();
    assert_eq!(etat.suggestions, ["noa@exemple.test", "autre@exemple.test"]);
    assert_eq!(
        etat.noms,
        [("noa@exemple.test".into(), "Nouvelle signature".into())].into()
    );
    assert!(stockage::lire(&db, 2).unwrap().noms.is_empty());
}

#[test]
fn le_flux_se_recycle_apres_sa_periode_et_rien_sans_regle() {
    let app = boite();
    let db = app.db.writer().unwrap();
    lettre(&db, RECUS, 1, "vieux", "lettre@flux.test", 31);
    lettre(&db, RECUS, 2, "recent", "lettre@flux.test", 29);
    lettre(&db, RECUS, 3, "reception", "noa@exemple.test", 400);
    assert!(recycles(&db).is_empty());
    regle(&db, Genre::Flux, "", 30);
    assert_eq!(recycles(&db), ["flux:vieux"]);
}

#[test]
fn la_migration_donne_le_defaut_aux_boites_sans_reglage_du_flux() {
    let app = boite();
    let db = app.db.writer().unwrap();
    // Avant la migration, la boîte 1 n’a pas réglé son Flux ; la boîte 2 l’a réglé.
    regle(&db, Genre::Adresse, "noa@exemple.test", 30);
    stockage::regler(&db, 2, Genre::Flux, "", Some(30)).unwrap();
    db.execute_batch(include_str!(
        "../../migrations/055-recyclage-du-flux/up.sql"
    ))
    .unwrap();
    assert_eq!(stockage::lire(&db, 1).unwrap().flux, Some(90));
    assert_eq!(stockage::lire(&db, 2).unwrap().flux, Some(30));
    lettre(&db, RECUS, 1, "ancien", "lettre@flux.test", 91);
    lettre(&db, RECUS, 2, "trimestre", "lettre@flux.test", 89);
    assert_eq!(recycles(&db), ["flux:ancien"]);
}

#[test]
fn une_reponse_recente_remet_l_horloge_a_zero() {
    let app = boite();
    let db = app.db.writer().unwrap();
    lettre(&db, RECUS, 1, "repondu", "noa@exemple.test", 100);
    lettre(&db, RECUS, 2, "oublie", "noa@exemple.test", 100);
    lettre(&db, ENVOYES, 3, "repondu", "alice@recette.test", 10);
    regle(&db, Genre::Adresse, "noa@exemple.test", 30);
    assert_eq!(recycles(&db), ["reception:oublie"]);
}

#[test]
fn la_periode_la_plus_longue_l_emporte_et_un_domaine_vaut_pour_ses_adresses() {
    let app = boite();
    let db = app.db.writer().unwrap();
    lettre(&db, RECUS, 1, "garde", "lettre@flux.test", 100);
    lettre(&db, RECUS, 2, "domaine", "noa@exemple.test", 91);
    lettre(&db, RECUS, 3, "autre", "zoe@ailleurs.test", 91);
    regle(&db, Genre::Flux, "", 30);
    regle(&db, Genre::Adresse, "lettre@flux.test", 730);
    regle(&db, Genre::Domaine, "exemple.test", 90);
    assert_eq!(recycles(&db), ["reception:domaine"]);
}

#[test]
fn un_fil_exclu_n_est_jamais_recycle() {
    let app = boite();
    let db = app.db.writer().unwrap();
    lettre(&db, RECUS, 1, "exclu", "lettre@flux.test", 400);
    lettre(&db, RECUS, 2, "recycle", "lettre@flux.test", 400);
    regle(&db, Genre::Flux, "", 30);
    stockage::exclure(&db, 1, "exclu", true).unwrap();
    assert!(stockage::exclu(&db, 1, "exclu").unwrap());
    assert_eq!(recycles(&db), ["flux:recycle"]);
    stockage::exclure(&db, 1, "exclu", false).unwrap();
    assert_eq!(recycles(&db), ["flux:exclu", "flux:recycle"]);
}

#[test]
fn le_recyclage_depose_une_operation_corbeille_par_liste() {
    let app = boite();
    {
        let db = app.db.writer().unwrap();
        lettre(&db, RECUS, 1, "vieux", "lettre@flux.test", 400);
    }
    crate::operations::recycler(&app.db, 1, "flux", &["vieux".to_owned()]).unwrap();
    let db = app.db.reader().unwrap();
    assert_eq!(corbeilles(&db), [format!("corbeille:{CORBEILLE}")]);
    // Le fil quitte aussitôt le Flux : le passage suivant ne le dépose pas une seconde fois.
    assert!(recycles(&db).is_empty());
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
async fn la_lettre_de_pli_change_de_section_sans_toucher_aux_autres_boites() {
    let app = boite();
    let chemin = "/api/v1/recycling/presentation";
    let session = "/api/v1/session";
    let depart = appel(&app, "GET", session, None).await.1;
    let date = &depart["recyclage_recu_le"];
    assert!(date.is_i64());
    assert_eq!(depart["recyclage_a_presenter"], true);
    assert_eq!(
        appel(&app, "POST", chemin, None).await.0,
        StatusCode::NO_CONTENT
    );
    for (action, montree, nouvelle) in [
        ("retirer", false, false),
        ("remettre", true, false),
        ("non_lue", true, true),
    ] {
        let resultat = appel(&app, "PUT", chemin, Some(json!({"action":action}))).await;
        assert_eq!(resultat, (StatusCode::OK, json!({"recu_le":date})));
        let etat = appel(&app, "GET", session, None).await.1;
        assert_eq!(etat.get("recyclage_recu_le"), montree.then_some(date));
        assert_eq!(
            etat.get("recyclage_a_presenter"),
            nouvelle.then_some(&json!(true))
        );
        assert!(
            !stockage::lire(&app.db.reader().unwrap(), 2)
                .unwrap()
                .presentation_lue
        );
    }
    let db = app.db.reader().unwrap();
    let autre: (Option<i64>, bool) = db
        .query_row(
            "SELECT read_at,dismissed FROM recycling_presentations WHERE account_id=2",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(autre, (None, false));
    assert_eq!(
        db.query_row("SELECT count(*) FROM messages", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[tokio::test]
async fn la_page_regle_lit_et_refuse_un_reglage_invalide() {
    let app = boite();
    // Le service compte les fils à recycler à son heure : les lettres se datent sur elle.
    let il_y_a = |jours: i64| crate::horloge::maintenant() - jours * JOUR;
    {
        let db = app.db.writer().unwrap();
        for uid in 1..=3 {
            lettre_recue(
                &db,
                RECUS,
                uid,
                &format!("noa-{uid}"),
                "noa@exemple.test",
                il_y_a(60),
            );
        }
        lettre_recue(&db, RECUS, 4, "zoe", "Zoe@Ailleurs.test", il_y_a(40));
    }
    for corps in [
        json!({"genre": "flux", "jours": 45}),
        json!({"genre": "adresse", "cible": "sans-arobase", "jours": 30}),
        json!({"genre": "domaine", "cible": "local", "jours": 30}),
        json!({"genre": "adresse", "cible": "a b@exemple.test", "jours": 30}),
    ] {
        let (statut, _) = appel(&app, "PUT", "/api/v1/recycling", Some(corps)).await;
        assert_eq!(statut, StatusCode::UNPROCESSABLE_ENTITY);
    }
    let (statut, effet) = appel(
        &app,
        "PUT",
        "/api/v1/recycling",
        Some(json!({"genre": "domaine", "cible": "@Exemple.TEST", "jours": 90})),
    )
    .await;
    // Vieux de soixante jours, les fils de Noa restent en deçà des quatre-vingt-dix jours.
    assert_eq!((statut, effet), (StatusCode::OK, json!({"aussitot": 0})));
    appel(
        &app,
        "PUT",
        "/api/v1/recycling",
        Some(json!({"genre": "flux", "jours": 30})),
    )
    .await;
    // Une adresse se règle en minuscules ; le fil de Zoé, vieux de quarante jours, part.
    // Seul ce réglage recycle : son compte ne dépend pas du passage qu’il réveille.
    let (statut, effet) = appel(
        &app,
        "PUT",
        "/api/v1/recycling",
        Some(json!({"genre": "adresse", "cible": "Zoe@Ailleurs.test", "jours": 30})),
    )
    .await;
    assert_eq!((statut, effet), (StatusCode::OK, json!({"aussitot": 1})));
    // Réglée, l’adresse de Zoé quitte les suggestions.
    let (_, etat) = appel(&app, "GET", "/api/v1/recycling", None).await;
    assert_eq!(
        etat,
        json!({
            "flux": 30,
            "regles": [
                {"genre": "adresse", "cible": "zoe@ailleurs.test", "jours": 30},
                {"genre": "domaine", "cible": "exemple.test", "jours": 90},
            ],
            "suggestions": ["noa@exemple.test"],
            "noms": {"noa@exemple.test": "Noa"},
            "presentation_lue": false,
        })
    );
    // La session annonce la lettre d’accueil tant qu’elle n’est pas lue.
    let session = appel(&app, "GET", "/api/v1/session", None).await.1;
    assert_eq!(session["recyclage_a_presenter"], json!(true));
    // « Ne pas recycler » retire la règle ; la lettre d’accueil se lit une fois.
    appel(
        &app,
        "PUT",
        "/api/v1/recycling",
        Some(json!({"genre": "flux", "jours": null})),
    )
    .await;
    let (statut, _) = appel(&app, "POST", "/api/v1/recycling/presentation", None).await;
    assert_eq!(statut, StatusCode::NO_CONTENT);
    let (_, etat) = appel(&app, "GET", "/api/v1/recycling", None).await;
    assert_eq!(
        (&etat["flux"], &etat["presentation_lue"]),
        (&Value::Null, &json!(true))
    );
    let session = appel(&app, "GET", "/api/v1/session", None).await.1;
    assert!(session.get("recyclage_a_presenter").is_none(), "{session}");
}

#[tokio::test]
async fn un_fil_s_exclut_du_recyclage_et_s_y_rend() {
    let app = boite();
    let chemin = "/api/v1/threads/vieux/recycling";
    assert_eq!(
        appel(&app, "GET", chemin, None).await.1,
        json!({"exclu": false})
    );
    let (statut, corps) = appel(&app, "PUT", chemin, Some(json!({"exclu": true}))).await;
    assert_eq!((statut, corps), (StatusCode::OK, json!({"exclu": true})));
    assert_eq!(
        appel(&app, "GET", chemin, None).await.1,
        json!({"exclu": true})
    );
    let (statut, _) = appel(&app, "PUT", chemin, Some(json!({"exclu": "oui"}))).await;
    assert_eq!(statut, StatusCode::UNPROCESSABLE_ENTITY);
}

#[test]
fn un_passage_depose_les_operations_dues_et_rend_les_boites_a_reveiller() {
    let app = boite();
    {
        let db = app.db.writer().unwrap();
        lettre(&db, RECUS, 1, "vieux", "lettre@flux.test", 400);
        lettre(&db, RECUS, 2, "domaine", "noa@exemple.test", 400);
    }
    // Sans règle, rien ne part et aucune file ne se réveille.
    assert!(super::passage(&app.db, MAINTENANT).unwrap().is_empty());
    {
        let db = app.db.writer().unwrap();
        regle(&db, Genre::Flux, "", 30);
        regle(&db, Genre::Domaine, "exemple.test", 30);
    }
    assert_eq!(super::passage(&app.db, MAINTENANT).unwrap(), [1]);
    let corbeille = format!("corbeille:{CORBEILLE}");
    assert_eq!(
        corbeilles(&app.db.reader().unwrap()),
        [corbeille.clone(), corbeille]
    );
    // Partis, les fils ne se déposent pas de nouveau.
    assert!(super::passage(&app.db, MAINTENANT).unwrap().is_empty());
}

#[test]
fn une_cible_se_lit_en_minuscules_et_un_domaine_garde_ses_tirets() {
    let longue = format!("{}@exemple.test", "a".repeat(254 - 13));
    assert_eq!(longue.len(), 254);
    for (genre, brute, attendue) in [
        (Genre::Flux, "ignorée", Some("")),
        (
            Genre::Adresse,
            " Noa@Exemple.TEST ",
            Some("noa@exemple.test"),
        ),
        (Genre::Adresse, longue.as_str(), Some(longue.as_str())),
        (Genre::Adresse, "@exemple.test", None),
        (Genre::Adresse, "noa@exemple", None),
        (
            Genre::Domaine,
            "@Le-Quartier.test",
            Some("le-quartier.test"),
        ),
        (Genre::Domaine, "quartier..test", None),
        (Genre::Domaine, "quartier.test/", None),
        (Genre::Domaine, "", None),
    ] {
        assert_eq!(super::cible(genre, brute).as_deref(), attendue, "{brute}");
    }
    assert_eq!(super::cible(Genre::Adresse, &format!("a{longue}")), None);
}
