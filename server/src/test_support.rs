use std::sync::Arc;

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
use serde_json::Value;
use tokio_rustls::{
    TlsAcceptor,
    rustls::{ServerConfig, pki_types::PrivatePkcs8KeyDer},
};
use tower::ServiceExt;

use tempfile::TempDir;

use crate::{Error, db::Database, http};

/// Les bancs d’envoi qui ne portent pas sur le délai d’annulation l’annulent : leurs
/// lettres partent tout de suite, comme avant le délai par défaut.
pub(crate) const SANS_DELAI_D_ANNULATION: &str = "
    INSERT OR REPLACE INTO compose_preferences(account_id,format,send_shortcut,undo_delay)
    SELECT id,'html',0,0 FROM accounts;";

pub(crate) const BOITES_DE_TEST: &str = "
    INSERT INTO server_profiles(id,name,imap_host,imap_port,imap_tls,smtp_host,smtp_port,smtp_tls,domains,active,local_test) VALUES(1,'Banc','127.0.0.1',993,'implicit','127.0.0.1',465,'implicit','[]',1,1);
    INSERT INTO users VALUES(1),(2);
    INSERT INTO accounts VALUES(1,1,'alice@recette.test',1,x''),(2,2,'bob@recette.test',1,x'');
    INSERT INTO folders(id,account_id,remote_path,role,uidvalidity,uidnext) VALUES
        (1,1,'INBOX','inbox',1,10),(2,1,'Atelier',NULL,1,1),(3,2,'INBOX','inbox',1,1);
    INSERT INTO inbox_markers VALUES(1,1,10),(2,1,1);";

pub(crate) struct TestApp {
    pub db: Arc<Database>,
    data_dir: TempDir,
}

impl TestApp {
    pub fn new() -> Result<Self, Error> {
        Self::open(tempfile::tempdir()?)
    }

    fn open(data_dir: TempDir) -> Result<Self, Error> {
        let db = Arc::new(Database::open(data_dir.path())?);
        Ok(Self { db, data_dir })
    }

    /// Le dossier des données de l’instance de test.
    pub fn dossier(&self) -> &std::path::Path {
        self.data_dir.path()
    }

    pub fn reopen(self) -> Result<Self, Error> {
        drop(self.db);
        Self::open(self.data_dir)
    }

    pub fn router(&self) -> Router {
        http::router(
            Arc::clone(&self.db),
            Default::default(),
            crate::session::SessionConfig::parse(None, "60").unwrap(),
        )
        .unwrap()
    }
}

/// Tient l’écriture de la base dans un autre fil jusqu’à l’appel de la fonction rendue :
/// une tâche qui veut écrire attend jusque-là, quelle que soit la vitesse de la machine.
pub(crate) fn tenir_l_ecriture(
    db: &Arc<Database>,
) -> Result<impl FnOnce() -> Result<(), Error>, Error> {
    let (tenue, prise) = std::sync::mpsc::channel();
    let (liberation, attente) = std::sync::mpsc::channel::<()>();
    let db = db.clone();
    let fil = std::thread::spawn(move || -> Result<(), Error> {
        let _ecriture = db.writer()?;
        let _ = tenue.send(());
        let _ = attente.recv();
        Ok(())
    });
    prise.recv()?;
    Ok(move || {
        liberation.send(())?;
        fil.join()
            .map_err(|_| "le fil qui tient l’écriture a paniqué")?
    })
}

pub(crate) fn tls_acceptor() -> TlsAcceptor {
    let cert = rcgen::generate_simple_self_signed(vec!["localhost".into()]).unwrap();
    let key = PrivatePkcs8KeyDer::from(cert.signing_key.serialize_der());
    let config = ServerConfig::builder()
        .with_no_client_auth()
        .with_single_cert(vec![cert.cert.der().clone()], key.into())
        .unwrap();
    TlsAcceptor::from(Arc::new(config))
}

/// La clé de session des bancs qui confient un jeton chiffré, tirée d’un secret fixe.
pub(crate) fn cle_de_session() -> Option<ring::aead::LessSafeKey> {
    crate::session::SessionConfig::parse(Some(&"07".repeat(32)), "60")
        .unwrap()
        .key
}

/// Alice (compte 1) et Bob (compte 2), chacun avec la session de jeton `[compte; 32]`
/// qu’emploie `appeler`.
pub(crate) fn alice_et_bob() -> TestApp {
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
    app
}

/// Appelle le routeur au nom du compte de test `compte`, dont la session a pour jeton
/// `[compte; 32]`, et rend le statut de la réponse et son corps JSON (`null` sans corps).
pub(crate) async fn appeler(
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

/// Les traces émises sur ce fil tant que le journal vit, écrites sans couleurs.
pub(crate) struct Journal {
    lignes: Arc<std::sync::Mutex<Vec<u8>>>,
    // Les gardes se rendent dans l’ordre inverse de leur pose : l’abonnement d’abord.
    _abonnement: tracing::subscriber::DefaultGuard,
    _muet: tracing::dispatcher::DefaultGuard,
}

impl Journal {
    pub(crate) fn ouvrir() -> Self {
        let lignes = Arc::new(std::sync::Mutex::new(Vec::new()));
        let ecrivain = {
            let lignes = lignes.clone();
            move || Tampon(lignes.clone())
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
        Self {
            lignes,
            _abonnement,
            _muet,
        }
    }

    pub(crate) fn texte(&self) -> String {
        String::from_utf8(self.lignes.lock().unwrap().clone()).unwrap()
    }
}

struct Tampon(Arc<std::sync::Mutex<Vec<u8>>>);

impl std::io::Write for Tampon {
    fn write(&mut self, octets: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(octets);
        Ok(octets.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}
