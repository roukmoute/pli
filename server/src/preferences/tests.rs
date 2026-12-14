use axum::{
    Router,
    http::{Method, StatusCode},
};
use ring::digest::{SHA256, digest};
use rusqlite::params;
use serde_json::{Value, json};

use super::{router, stockage};
use crate::{
    pages::PageConfig,
    preferences::{Densite, FormatHoraire, Globaux, Langue, Largeur, Reglage, Theme},
    test_support::{BOITES_DE_TEST, TestApp, appeler},
};

/// Alice (compte 1) et Bob (compte 2), chacun avec sa session ; le serveur sert 30 lignes.
fn banc() -> (TestApp, Router) {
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
    let routeur = router(PageConfig::parse(Some("30")).unwrap()).with_state(app.db.clone());
    (app, routeur)
}

fn etat(valeur: Value, herite: bool, modifiable: bool) -> Value {
    json!({ "valeur": valeur, "herite": herite, "modifiable": modifiable })
}

fn defauts() -> Value {
    json!({
        "langue": etat(json!("fr"), true, true),
        "fuseau": etat(Value::Null, true, true),
        "format_horaire": etat(json!("24h"), true, true),
        "lignes_par_page": etat(json!(30), true, true),
        "lu_a_l_ouverture": etat(json!(true), true, true),
        "lecture_en_serie": etat(json!(false), true, true),
        "theme": etat(json!("clair"), true, true),
        "largeur_lecture": etat(json!("normale"), true, true),
        "densite": etat(json!("confortable"), true, true),
    })
}

async fn lire(routeur: &Router, compte: u8) -> Value {
    let (statut, corps) = appeler(routeur, Method::GET, "/v1/preferences", compte, None).await;
    assert_eq!(statut, StatusCode::OK);
    corps
}

#[tokio::test]
async fn sans_choix_le_compte_suit_l_instance_et_le_serveur() {
    let (_app, routeur) = banc();
    assert_eq!(lire(&routeur, 1).await, defauts());
    let (statut, _) = appeler(&routeur, Method::GET, "/v1/preferences", 9, None).await;
    assert_eq!(statut, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn garde_les_choix_du_compte_pour_lui_seul_et_les_rend_a_l_instance() {
    let (_app, routeur) = banc();
    let choix = json!({
        "langue": "en",
        "fuseau": "America/New_York",
        "format_horaire": "12h",
        "lignes_par_page": 12,
        "lu_a_l_ouverture": false,
        "lecture_en_serie": true,
    });
    let (statut, corps) = appeler(&routeur, Method::PUT, "/v1/preferences", 1, Some(choix)).await;
    assert_eq!(statut, StatusCode::OK);
    let mut attendu = defauts();
    attendu["langue"] = etat(json!("en"), false, true);
    attendu["fuseau"] = etat(json!("America/New_York"), false, true);
    attendu["format_horaire"] = etat(json!("12h"), false, true);
    attendu["lignes_par_page"] = etat(json!(12), false, true);
    attendu["lu_a_l_ouverture"] = etat(json!(false), false, true);
    attendu["lecture_en_serie"] = etat(json!(true), false, true);
    assert_eq!(corps, attendu);
    assert_eq!(lire(&routeur, 1).await, attendu);
    assert_eq!(lire(&routeur, 2).await, defauts());
    // Sans valeur, chaque préférence revient à l’instance ou au comportement par défaut.
    let (statut, corps) =
        appeler(&routeur, Method::PUT, "/v1/preferences", 1, Some(json!({}))).await;
    assert_eq!(statut, StatusCode::OK);
    assert_eq!(corps, defauts());
}

#[tokio::test]
async fn refuse_une_preference_que_la_base_ne_peut_garder() {
    let (_app, routeur) = banc();
    for entree in [
        json!({ "lignes_par_page": 0 }),
        json!({ "lignes_par_page": 101 }),
        json!({ "fuseau": "Paris !" }),
        json!({ "fuseau": "" }),
        json!({ "fuseau": "A".repeat(65) }),
        json!({ "langue": "de" }),
        json!({ "format_horaire": "24" }),
        json!({ "theme": "sombre" }),
        json!("tout"),
    ] {
        let (statut, corps) = appeler(
            &routeur,
            Method::PUT,
            "/v1/preferences",
            1,
            Some(entree.clone()),
        )
        .await;
        assert_eq!(statut, StatusCode::UNPROCESSABLE_ENTITY, "{entree}");
        assert_eq!(corps["code"], "reglage_invalide", "{entree}");
    }
    for entree in [
        json!({ "lignes_par_page": 1, "fuseau": "Etc/GMT+12" }),
        json!({ "lignes_par_page": 100, "fuseau": "A".repeat(64) }),
    ] {
        let (statut, _) = appeler(
            &routeur,
            Method::PUT,
            "/v1/preferences",
            1,
            Some(entree.clone()),
        )
        .await;
        assert_eq!(statut, StatusCode::OK, "{entree}");
    }
    assert_eq!(lire(&routeur, 2).await, defauts());
}

fn verrouille<T>(valeur: T) -> Reglage<T> {
    Reglage {
        valeur,
        modifiable: false,
    }
}

#[tokio::test]
async fn un_reglage_verrouille_s_impose_au_compte_qui_ne_peut_plus_le_changer() {
    let (app, routeur) = banc();
    let choix = json!({ "langue": "fr", "format_horaire": "24h", "lignes_par_page": 8 });
    let (statut, _) = appeler(
        &routeur,
        Method::PUT,
        "/v1/preferences",
        1,
        Some(choix.clone()),
    )
    .await;
    assert_eq!(statut, StatusCode::OK);
    let instance = Globaux {
        theme: verrouille(Theme::Sombre),
        langue: verrouille(Langue::En),
        format_horaire: verrouille(FormatHoraire::H12),
        largeur_lecture: verrouille(Largeur::Large),
        densite: verrouille(Densite::Compacte),
        lignes_par_page: verrouille(Some(20)),
    };
    stockage::regler_globaux(&app.db, &instance).unwrap();
    let vue = lire(&routeur, 1).await;
    assert_eq!(vue["langue"], etat(json!("en"), true, false));
    assert_eq!(vue["format_horaire"], etat(json!("12h"), true, false));
    assert_eq!(vue["lignes_par_page"], etat(json!(20), true, false));
    assert_eq!(vue["theme"], etat(json!("sombre"), true, false));
    assert_eq!(vue["largeur_lecture"], etat(json!("large"), true, false));
    assert_eq!(vue["densite"], etat(json!("compacte"), true, false));
    // Le compte garde ses autres préférences, mais ne touche plus aux réglages fixés.
    for entree in [
        json!({ "langue": "fr" }),
        json!({ "format_horaire": "24h" }),
        json!({ "lignes_par_page": 8 }),
    ] {
        let (statut, corps) = appeler(
            &routeur,
            Method::PUT,
            "/v1/preferences",
            1,
            Some(entree.clone()),
        )
        .await;
        assert_eq!(statut, StatusCode::UNPROCESSABLE_ENTITY, "{entree}");
        assert_eq!(corps["code"], "reglage_verrouille", "{entree}");
    }
    let (statut, corps) = appeler(
        &routeur,
        Method::PUT,
        "/v1/preferences",
        1,
        Some(json!({ "fuseau": "Europe/Paris", "lecture_en_serie": true })),
    )
    .await;
    assert_eq!(statut, StatusCode::OK);
    assert_eq!(corps["fuseau"], etat(json!("Europe/Paris"), false, true));
    assert_eq!(corps["lecture_en_serie"], etat(json!(true), false, true));
    assert_eq!(corps["langue"], etat(json!("en"), true, false));
    // Déverrouillé, le réglage rend la main au compte, qui choisit de nouveau.
    stockage::regler_globaux(
        &app.db,
        &Globaux {
            langue: Reglage {
                valeur: Langue::En,
                modifiable: true,
            },
            ..instance
        },
    )
    .unwrap();
    let (statut, corps) = appeler(
        &routeur,
        Method::PUT,
        "/v1/preferences",
        1,
        Some(json!({ "langue": "fr" })),
    )
    .await;
    assert_eq!(statut, StatusCode::OK);
    assert_eq!(corps["langue"], etat(json!("fr"), false, true));
}

#[test]
fn la_taille_de_page_suit_le_compte_libre_sinon_l_instance() {
    let app = TestApp::new().unwrap();
    app.db
        .writer()
        .unwrap()
        .execute_batch(BOITES_DE_TEST)
        .unwrap();
    let lire = |compte| stockage::lignes_par_page(&app.db.reader().unwrap(), compte).unwrap();
    assert_eq!(lire(Some(1)), None);
    let choix = stockage::DuCompte {
        lignes_par_page: Some(7),
        ..Default::default()
    };
    stockage::regler_compte(&app.db, 1, &choix).unwrap();
    assert_eq!(lire(Some(1)), Some(7));
    assert_eq!(lire(Some(2)), None);
    assert_eq!(lire(None), None);
    let mut instance = stockage::globaux(&app.db.reader().unwrap()).unwrap();
    instance.lignes_par_page = Reglage {
        valeur: Some(12),
        modifiable: true,
    };
    stockage::regler_globaux(&app.db, &instance).unwrap();
    assert_eq!(lire(Some(1)), Some(7));
    assert_eq!(lire(Some(2)), Some(12));
    assert_eq!(lire(None), Some(12));
    instance.lignes_par_page.modifiable = false;
    stockage::regler_globaux(&app.db, &instance).unwrap();
    assert_eq!(lire(Some(1)), Some(12));
}
