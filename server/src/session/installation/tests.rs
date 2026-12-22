use super::*;
use crate::test_support::{TestApp, alice_et_bob, appeler};
use axum::http::Method;
use ring::aead::LessSafeKey;
use serde_json::{Value, json};

const ALICE: &str = "alice@recette.test";
const BOB: &str = "bob@recette.test";
const INVITATIONS: &str = "/api/v1/invitations";
const ETAT: &str = "/api/v1/installation/etat";
const INSTALLER: &str = "/api/v1/installation";

fn champs(adresse: &str) -> Value {
    json!({"nom":" Alice ","adresse":adresse,"secret":"fictif",
        "imap":{"host":"imap.exemple.test","port":993,"tls":"implicit"},
        "smtp":{"host":"smtp.exemple.test","port":587,"tls":"starttls"}})
}

fn personne(adresse: &str) -> Inscription {
    serde_json::from_value::<Configuration>(champs(adresse))
        .unwrap()
        .valider(false)
        .map_err(|e| e.0)
        .unwrap()
}

fn cle() -> LessSafeKey {
    SessionConfig::parse(Some(&"ef".repeat(32)), "60")
        .unwrap()
        .key
        .unwrap()
}

#[test]
fn seul_un_navigateur_local_en_direct_se_passe_du_code() {
    let pair = Some(Extension(ConnectInfo("127.0.0.1:1024".parse().unwrap())));
    let mut h = HeaderMap::new();
    assert!(!local(&pair, &h));
    h.insert("host", "localhost:8080".parse().unwrap());
    assert!(!local(&pair, &h));
    h.insert("origin", "http://localhost:8080".parse().unwrap());
    assert!(local(&pair, &h));
    assert!(!local(&None, &h));
    let distant = Some(Extension(ConnectInfo("192.0.2.3:1024".parse().unwrap())));
    assert!(!local(&distant, &h));
    for nom in ["forwarded", "x-forwarded-for", "x-forwarded-proto"] {
        h.insert(nom, "public".parse().unwrap());
        assert!(!local(&pair, &h));
        h.remove(nom);
    }
    h.insert("origin", "https://localhost:8080".parse().unwrap());
    assert!(local(&pair, &h));
    h.insert("origin", "https://courrier.example".parse().unwrap());
    assert!(!local(&pair, &h));
    h.insert("host", "courrier.example".parse().unwrap());
    assert!(!local(&pair, &h));
}

#[test]
fn valide_la_personne_et_les_deux_serveurs() {
    let verifier = |v: Value, banc| {
        serde_json::from_value::<Configuration>(v)
            .unwrap()
            .valider(banc)
    };
    let mut v = champs(ALICE);
    v["nom"] = json!("a".repeat(100));
    let profil = verifier(v.clone(), false).map_err(|e| e.0).unwrap().profil;
    assert!(profil.active);
    assert!(!profil.local_test);
    assert!(!profil.external_mailboxes);
    assert!(!profil.auto_provisioning);
    assert!(profil.domains.is_empty());
    for (champ, contenu) in [
        ("nom", " "),
        ("nom", "A\nB"),
        ("adresse", "faux"),
        ("adresse", "a@b@c"),
        ("secret", ""),
        ("nom", &"n".repeat(101)),
    ] {
        let mut saisie = v.clone();
        saisie[champ] = json!(contenu);
        assert!(verifier(saisie, false).is_err());
    }
    for (id, mot) in [("", "a"), ("b", ""), ("a\rb", "c")] {
        let mut saisie = v.clone();
        saisie["envoi"] = json!({"identifiant":id,"secret":mot});
        assert!(verifier(saisie, false).is_err());
    }
    v["smtp"]["port"] = json!(0);
    assert!(verifier(v.clone(), false).is_err());
    v["smtp"]["port"] = json!(465);
    v["imap"]["host"] = json!("127.0.0.1");
    assert!(
        !verifier(v.clone(), true)
            .map_err(|e| e.0)
            .unwrap()
            .profil
            .local_test
    );
    v["smtp"]["host"] = json!("127.0.0.1");
    assert!(
        verifier(v.clone(), true)
            .map_err(|e| e.0)
            .unwrap()
            .profil
            .local_test
    );
    assert!(
        !verifier(v.clone(), false)
            .map_err(|e| e.0)
            .unwrap()
            .profil
            .local_test
    );
    v["imap"]["host"] = json!("imap.exemple.test");
    assert!(
        !verifier(v, true)
            .map_err(|e| e.0)
            .unwrap()
            .profil
            .local_test
    );
}

#[tokio::test]
async fn la_premiere_inscription_distante_exige_le_code_de_demarrage() -> Result<(), Error> {
    let app = TestApp::new()?;
    let conf = SessionConfig::parse(Some(&"ab".repeat(32)), "60")?;
    let code = conf.installation.encode();
    let r = crate::http::router(app.db.clone(), Default::default(), conf)?;
    let etat = appeler(&r, Method::POST, ETAT, 0, Some(json!({}))).await;
    assert_eq!(
        etat.1,
        json!({"premiere":true,"adresse":null,"code_requis":true,"banc":false})
    );
    for demande in [
        champs(ALICE),
        json!({"invitation":"invalide","nom":"a","adresse":ALICE,"secret":"a","imap":champs(ALICE)["imap"],"smtp":champs(ALICE)["smtp"]}),
    ] {
        assert_eq!(
            appeler(&r, Method::POST, INSTALLER, 0, Some(demande))
                .await
                .0,
            StatusCode::FORBIDDEN
        );
    }
    let mut v = champs(ALICE);
    v["code"] = json!(code);
    v["imap"]["host"] = json!("127.0.0.1");
    v["smtp"]["host"] = json!("127.0.0.1");
    assert_eq!(
        appeler(&r, Method::POST, INSTALLER, 0, Some(v.clone()))
            .await
            .1["code"],
        "imap_refuse"
    );
    assert!(neuve(&*app.db.reader()?)?);
    v["code"] = json!("incorrect");
    assert_eq!(
        appeler(&r, Method::POST, INSTALLER, 0, Some(v)).await.1["code"],
        "code_invalide"
    );
    Ok(())
}

#[tokio::test]
async fn un_cookie_perime_ne_propose_l_assistant_que_sur_une_base_vierge() -> Result<(), Error> {
    let app = TestApp::new()?;
    let r = app.router();
    let (statut, session) = appeler(&r, Method::GET, "/api/v1/session", 0, None).await;
    assert_eq!(statut, StatusCode::UNAUTHORIZED);
    assert_eq!(session["code"], "installation_requise");
    // Le même cookie périmé, une fois la première boîte configurée, ne doit
    // jamais rouvrir l’assistant.
    stockage::inscrire(
        &mut *app.db.writer()?,
        &cle(),
        Autorisation::Premiere,
        personne(ALICE),
    )?
    .map_err(|e| e.0)
    .unwrap();
    let (statut, session) = appeler(&r, Method::GET, "/api/v1/session", 0, None).await;
    assert_eq!(statut, StatusCode::UNAUTHORIZED);
    assert_eq!(session["code"], "session_expiree");
    Ok(())
}

#[test]
fn deux_installations_concurrentes_ne_creent_qu_un_seul_proprietaire() -> Result<(), Error> {
    let app = TestApp::new()?;
    let db = &mut *app.db.writer()?;
    let k = cle();
    let inscrire = |db: &mut Connection, adresse| {
        stockage::inscrire(db, &k, Autorisation::Premiere, personne(adresse))
    };
    let id = inscrire(db, ALICE)?.map_err(|e| e.0).unwrap();
    assert!(inscrire(db, BOB)?.is_err());
    assert!(sur_invitation(db)?);
    assert_eq!(
        db.query_row("SELECT count(*) FROM server_profiles", [], |r| r
            .get::<_, i64>(0))?,
        1
    );
    assert_eq!(
        db.query_row(
            "SELECT display_name FROM identities WHERE account_id=?1",
            [id],
            |r| r.get::<_, String>(0)
        )?,
        "Alice"
    );
    assert!(secret_smtp(db, &k, id)?.is_none());
    verifier_dernier_compte(db, id)
}

fn verifier_dernier_compte(db: &mut Connection, id: i64) -> Result<(), Error> {
    let t = Token::generate()?;
    store::open(db, id, ALICE.into(), &t, None, 60)?;
    assert!(matches!(
        comptes::retirer(db, &t, id)?,
        comptes::Retrait::Interdit
    ));
    assert!(!neuve(db)?);
    Ok(())
}

#[tokio::test]
async fn invitations_liees_a_une_adresse_revocables_et_a_usage_unique() -> Result<(), Error> {
    let app = alice_et_bob();
    let r = app.router();
    let email = "carol@recette.test";
    let corps = || Some(json!({"adresse":email}));
    for methode in [Method::GET, Method::POST, Method::DELETE] {
        assert_eq!(
            appeler(&r, methode, INVITATIONS, 2, corps()).await.0,
            StatusCode::FORBIDDEN
        );
    }
    assert_eq!(
        appeler(
            &r,
            Method::POST,
            INVITATIONS,
            1,
            Some(json!({"adresse":BOB}))
        )
        .await
        .0,
        StatusCode::CONFLICT
    );
    let creer = || async {
        let (statut, v) = appeler(&r, Method::POST, INVITATIONS, 1, corps()).await;
        assert_eq!(statut, StatusCode::OK);
        v["invitation"].as_str().unwrap().to_string()
    };
    let consulter = |s: &str| appeler(&r, Method::POST, ETAT, 0, Some(json!({"invitation":s})));
    let premier = creer().await;
    let second = creer().await;
    assert_ne!(premier, second);
    assert_eq!(consulter(&premier).await.0, StatusCode::FORBIDDEN);
    let etat = consulter(&second).await.1;
    assert_eq!(etat["adresse"], email);
    assert_eq!(etat["code_requis"], false);
    assert_eq!(
        appeler(
            &r,
            Method::POST,
            ETAT,
            1,
            Some(json!({"invitation":second}))
        )
        .await
        .1["code"],
        "deja_connecte"
    );
    let liste = appeler(&r, Method::GET, INVITATIONS, 1, None).await.1;
    assert_eq!(liste[0]["adresse"], email);
    assert!(!liste.to_string().contains(&second));
    assert_eq!(
        appeler(&r, Method::DELETE, INVITATIONS, 1, corps()).await.0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(consulter(&second).await.0, StatusCode::FORBIDDEN);
    let expire = creer().await;
    app.db
        .writer()?
        .execute("UPDATE invitations SET expires_at=unixepoch()", [])?;
    assert_eq!(consulter(&expire).await.0, StatusCode::FORBIDDEN);
    let lien = creer().await;
    verifier_inscription(&app, &lien, email)
}

fn verifier_inscription(app: &TestApp, lien: &str, email: &str) -> Result<(), Error> {
    let droit = || Autorisation::Invite(Token::parse(lien).unwrap());
    let k = cle();
    let db = &mut *app.db.writer()?;
    assert!(stockage::inscrire(db, &k, droit(), personne("autre@recette.test"))?.is_err());
    let mut invite = personne(email);
    invite.envoi = Some(Smtp {
        identifiant: "relais".into(),
        secret: "distinct".into(),
    });
    let id = stockage::inscrire(db, &k, droit(), invite)?
        .map_err(|e| e.0)
        .unwrap();
    assert_eq!(
        secret_smtp(db, &k, id)?,
        Some(("relais".into(), "distinct".into()))
    );
    assert_eq!(
        db.query_row("SELECT count(DISTINCT user_id) FROM accounts", [], |r| r
            .get::<_, i64>(0))?,
        3
    );
    assert!(invitations::adresse(db, &Token::parse(lien).unwrap())?.is_none());
    assert!(stockage::inscrire(db, &k, droit(), personne(email))?.is_err());
    verifier_profil(db, email)
}

fn verifier_profil(db: &Connection, email: &str) -> Result<(), Error> {
    let profil = admin::for_mailbox(db, email, "recette.test")?.unwrap();
    assert_eq!(profil.profile.smtp.host, "smtp.exemple.test");
    assert!(!profil.profile.auto_provisioning);
    db.execute(
        "UPDATE server_profiles SET active=0 WHERE id=?1",
        [profil.id],
    )?;
    assert!(admin::for_mailbox(db, email, "recette.test")?.is_none());
    Ok(())
}
