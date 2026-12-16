//! Service de webmail lancé pour un test, et appels que partagent les tests du banc.

use std::{
    io::{BufRead, BufReader, Read},
    path::Path,
    process::{Child, ChildStdout, Command, Stdio},
    time::Duration,
};

use serde_json::{Value, json};
use webmail_server::Error;

struct ServerProcess(Child);

impl Drop for ServerProcess {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

pub struct TestService {
    process: ServerProcess,
    stdout: BufReader<ChildStdout>,
    log: String,
    pub base: String,
}

impl TestService {
    pub fn start(dir: &Path, token: &str, flag: &str) -> Result<Self, Error> {
        let mut process = ServerProcess(
            Command::new(env!("CARGO_BIN_EXE_webmail-server"))
                .env("WEBMAIL_LISTEN", "127.0.0.1:0")
                .env("WEBMAIL_DATA_DIR", dir)
                .env("WEBMAIL_ADMIN_TOKEN", token)
                .env("WEBMAIL_ALLOW_TEST_PROFILE", flag)
                .env("RUST_LOG", "trace")
                .env("NO_COLOR", "1")
                .env("WEBMAIL_SECRET_KEY", hex::encode([42; 32]))
                .env("WEBMAIL_SESSION_TTL_SECONDS", "300")
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()?,
        );
        let mut stdout = BufReader::new(process.0.stdout.take().unwrap());
        let mut log = String::new();
        stdout.read_line(&mut log)?;
        let (_, address) = log
            .trim_end()
            .rsplit_once("address=")
            .ok_or("Adresse absente")?;
        let base = format!("http://{address}");
        Ok(Self {
            process,
            stdout,
            log,
            base,
        })
    }

    pub fn finish(mut self) -> Result<String, Error> {
        self.process.0.kill()?;
        self.process.0.wait()?;
        self.stdout.read_to_string(&mut self.log)?;
        self.process
            .0
            .stderr
            .take()
            .unwrap()
            .read_to_string(&mut self.log)?;
        Ok(self.log)
    }
}

/// Client HTTP des tests : sans proxy du système, et borné à dix secondes par requête.
pub fn client() -> Result<reqwest::Client, Error> {
    Ok(reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(10))
        .build()?)
}

/// Met en service le profil du banc : IMAPS sur le port donné, SMTPS sur celui que Docker
/// a attribué à GreenMail. Le diagnostic qui précède l’enregistrement passe par ces ports.
pub async fn install_bench(
    client: &reqwest::Client,
    base: &str,
    admin: &str,
    imaps: u16,
) -> Result<(), Error> {
    let servers = format!("{base}/api/admin/v1/servers");
    let catalog: Value = client
        .get(&servers)
        .bearer_auth(admin)
        .send()
        .await?
        .error_for_status()?
        .json()
        .await?;
    let mut profile = catalog["presets"][1].clone();
    assert_eq!(profile["imap"]["host"], "127.0.0.1");
    assert_eq!(profile["smtp"]["host"], "127.0.0.1");
    profile["imap"]["port"] = json!(imaps);
    profile["smtp"]["port"] = json!(std::env::var("PLI_BENCH_SMTPS_PORT")?.parse::<u16>()?);
    let credentials = json!({"username":"alice@recette.test","password":"alice-test"});
    client
        .post(&servers)
        .bearer_auth(admin)
        .json(&json!({"profile":profile,"credentials":credentials}))
        .send()
        .await?
        .error_for_status()?;
    Ok(())
}

pub const ATTENTE: Duration = Duration::from_secs(15);

/// Interroge le service jusqu’à ce que la réponse satisfasse la condition, dans `ATTENTE`.
pub async fn attendre(
    client: &reqwest::Client,
    url: &str,
    cookie: &str,
    prete: impl Fn(&Value) -> bool,
) -> Result<Value, Error> {
    attendre_pendant(ATTENTE, client, url, cookie, prete).await
}

/// Interroge le service jusqu’à ce que la réponse satisfasse la condition, dans le délai.
pub async fn attendre_pendant(
    delai: Duration,
    client: &reqwest::Client,
    url: &str,
    cookie: &str,
    prete: impl Fn(&Value) -> bool,
) -> Result<Value, Error> {
    let lecture = async {
        loop {
            let reponse: Value = client
                .get(url)
                .header("cookie", cookie)
                .send()
                .await?
                .error_for_status()?
                .json()
                .await?;
            if prete(&reponse) {
                return Ok::<_, Error>(reponse);
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    };
    tokio::time::timeout(delai, lecture).await?
}

pub fn session_cookie(response: &reqwest::Response) -> Result<String, Error> {
    Ok(response
        .headers()
        .get("set-cookie")
        .ok_or("Cookie absent")?
        .to_str()?
        .split_once(';')
        .ok_or("Attributs du cookie absents")?
        .0
        .to_owned())
}
