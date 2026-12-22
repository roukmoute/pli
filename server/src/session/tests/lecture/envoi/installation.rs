//! Vérifie les échanges IMAP et SMTP de l’assistant, puis la réutilisation des deux secrets.
use super::*;

const INSTALLER: &str = "/api/v1/installation";
const AUTH_DISTINCTE: &str = "AUTH PLAIN AHJlbGFpcwBleHBlZGl0aW9u\r\n";

fn formulaire(conf: &SessionConfig, imap: &TcpListener, smtp: &TcpListener) -> Value {
    let endpoint = |ecoute: &TcpListener| json!({"host":"127.0.0.1","port":ecoute.local_addr().unwrap().port(),"tls":"implicit"});
    json!({
        "code":conf.installation.encode(),"adresse":ALICE,"nom":"Alice","secret":PASS,
        "imap":endpoint(imap),"smtp":endpoint(smtp),
        "envoi":{"identifiant":"relais","secret":"expedition"}
    })
}

#[tokio::test]
async fn le_refus_smtp_laisse_l_assistant_ouvert_et_la_decouverte_reste_obligatoire()
-> Result<(), Error> {
    let app = TestApp::new()?;
    let conf = config();
    let imap = TcpListener::bind("127.0.0.1:0").await?;
    let smtp = TcpListener::bind("127.0.0.1:0").await?;
    let corps = formulaire(&conf, &imap, &smtp);
    let routeur = routes(&app, true, conf);
    let soumettre = || request(&routeur, Method::POST, INSTALLER, None, corps.clone());
    let accueil = login_dialog("OK bienvenue");
    let pair = imap_peer(imap, vec![accueil.clone(), accueil]);
    let refus = tokio::spawn(relais(
        smtp,
        false,
        vec![EHLO, (AUTH_DISTINCTE, b"535 refus\r\n")],
    ));
    assert_error(
        soumettre().await,
        StatusCode::UNPROCESSABLE_ENTITY,
        "smtp_refuse",
    );
    let (smtp, _) = refus.await?;
    assert!(crate::session::installation::neuve(&*app.db.reader()?)?);
    let accord = tokio::spawn(relais(
        smtp,
        false,
        vec![EHLO, (AUTH_DISTINCTE, b"235 ok\r\n")],
    ));
    // La deuxième connexion IMAP accepte le secret puis coupe avant de décrire INBOX.
    assert_error(
        soumettre().await,
        StatusCode::SERVICE_UNAVAILABLE,
        "compte_cree",
    );
    assert!(!crate::session::installation::neuve(&*app.db.reader()?)?);
    accord.await?;
    pair.await?;
    Ok(())
}

#[tokio::test]
async fn les_identifiants_du_relais_ne_servent_qu_a_l_envoi() -> Result<(), Error> {
    let app = TestApp::new()?;
    let conf = config();
    let imap = TcpListener::bind("127.0.0.1:0").await?;
    let smtp = TcpListener::bind("127.0.0.1:0").await?;
    let corps = formulaire(&conf, &imap, &smtp);
    let router = routes(&app, true, conf);
    let (accueil, _) = operations::messagerie(imap, vec![folders::inbox_dialog(7, 1)]);
    let essai = tokio::spawn(relais(
        smtp,
        false,
        vec![EHLO, (AUTH_DISTINCTE, b"235 ok\r\n")],
    ));
    let session = request(&router, Method::POST, INSTALLER, None, corps).await;
    assert_eq!(session.status, StatusCode::OK);
    let imap = accueil.await?;
    let en_tete = session.cookie.unwrap();
    let (cookie, attributs) = en_tete.split_once(';').unwrap();
    assert_eq!(attributs, " Path=/; Secure; HttpOnly; SameSite=Strict");
    let banc = Banc {
        app,
        router,
        cookie: cookie.into(),
    };
    banc.app
        .db
        .writer()?
        .execute_batch(SANS_DELAI_D_ANNULATION)?;
    creer(&banc)?;
    let (smtp, _) = essai.await?;
    let mut pas = lettre_pour_bob(b"550 refus\r\n");
    pas[1] = (AUTH_DISTINCTE, b"235 ok\r\n");
    let envoi = tokio::spawn(relais(smtp, false, pas));
    assert_eq!(
        envoyer(&banc, A, demande()).await.status,
        StatusCode::ACCEPTED
    );
    assert_eq!(attendre(&banc, "refuse").await.body["etat"], "refuse");
    envoi.await?;
    // À la reprise du service, le pair IMAP exige encore le mot de passe de la boîte.
    drop(banc.router);
    let pair = imap_peer(imap, vec![login_dialog("NO refus")]);
    let _reprise = Synchronizer::start(banc.app.db.clone(), config().key, true)?;
    timeout(ATTENTE_MAX, pair).await??;
    Ok(())
}
