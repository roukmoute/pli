//! Ouverture d’une boîte selon les règles de son profil : auto-provisionnement et boîtes
//! externes.

use super::{folders::*, *};

// Connexion d’une boîte qui découvre sa seule Réception, vide, puis se déconnecte.
fn premiere_connexion(adresse: &str) -> Dialogue {
    vec![
        (
            format!("LOGIN \"{adresse}\" \"{PASS}\""),
            "{tag} OK welcome\r\n".into(),
        ),
        status("INBOX", 7, 1),
        ok("CAPABILITY", "* CAPABILITY IMAP4rev1\r\n"),
        ok(r#"LIST "" "*""#, "* LIST () \"/\" INBOX\r\n"),
        ok("LOGOUT", "* BYE fin\r\n"),
    ]
}

async fn connecter(router: &Router, adresse: &str) -> Reply {
    request(router, Method::POST, URL, None, credentials(adresse)).await
}

fn comptes(app: &TestApp) -> Result<Vec<String>, Error> {
    Ok(app
        .db
        .reader()?
        .prepare("SELECT address FROM accounts ORDER BY id")?
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?)
}

#[tokio::test]
async fn sans_auto_provisionnement_seule_une_boite_deja_ouverte_se_connecte() -> Result<(), Error> {
    let app = TestApp::new()?;
    let router = routes(&app, true, config());
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    add_profile(&app, listener.local_addr()?.port(), true)?;
    app.db
        .writer()?
        .execute("UPDATE server_profiles SET auto_provisioning=0", [])?;
    // Le secret est vérifié d’abord : le refus ne renseigne que la titulaire de la boîte.
    let peer = imap_peer(
        listener,
        vec![login_dialog("OK welcome"), premiere_connexion(ALICE)],
    );
    assert_error(
        connecter(&router, ALICE).await,
        StatusCode::FORBIDDEN,
        "boite_non_provisionnee",
    );
    assert!(comptes(&app)?.is_empty());
    app.db.writer()?.execute_batch(
        "INSERT INTO users VALUES(1);
         INSERT INTO accounts VALUES(1,1,'alice@recette.test',1,x'');",
    )?;
    let ouverte = connecter(&router, ALICE).await;
    peer.await?;
    assert_eq!(ouverte.status, StatusCode::OK);
    assert_eq!(comptes(&app)?, [ALICE]);
    Ok(())
}

#[tokio::test]
async fn un_profil_qui_accepte_les_boites_externes_ouvre_un_domaine_non_cite() -> Result<(), Error>
{
    const ZOE: &str = "zoe@externe.test";
    let app = TestApp::new()?;
    let router = routes(&app, true, config());
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    add_profile(&app, listener.local_addr()?.port(), true)?;
    let peer = imap_peer(listener, vec![premiere_connexion(ZOE)]);
    // Sans profil pour son domaine, la boîte ne trouve aucun serveur.
    assert_error(
        connecter(&router, ZOE).await,
        StatusCode::UNAUTHORIZED,
        "identifiants_invalides",
    );
    app.db
        .writer()?
        .execute("UPDATE server_profiles SET external_mailboxes=1", [])?;
    let ouverte = connecter(&router, ZOE).await;
    // La réponse se vérifie avant le faux serveur : une boîte refusée ne s’y connecte jamais.
    assert_eq!(
        (ouverte.status, ouverte.body["address"].clone()),
        (StatusCode::OK, json!(ZOE))
    );
    peer.await?;
    assert_eq!(comptes(&app)?, [ZOE]);
    Ok(())
}
