//! Pannes du webmail réel : coupures provoquées par Toxiproxy entre le webmail et l’IMAPS
//! du banc, puis disque plein sur un petit tmpfs. `make test-pannes` les lance.
//!
//! Chaque test travaille dans sa propre boîte GreenMail, qu’il observe sans proxy par le
//! port IMAP en clair. Les tests qui règlent le proxy partagé passent l’un après l’autre.

mod commun;

use std::{
    path::{Path, PathBuf},
    time::Duration,
};

use commun::{TestService, attendre, attendre_pendant, client, install_bench, session_cookie};
use serde_json::{Value, json};
use tokio::{
    net::TcpStream,
    sync::{Mutex, MutexGuard},
    time::timeout,
};
use webmail_server::Error;

type Imap = async_imap::Session<TcpStream>;

const SECRET: &str = "pannes-test";
// L’exécuteur reprend une opération dix secondes après une panne ; la marge couvre un banc chargé.
const REPRISE: Duration = Duration::from_secs(45);
// Chaque réponse de la messagerie traîne ce délai dans le proxy : une coupure la perd.
const RETARD: Duration = Duration::from_secs(1);
const ADMIN: &str = "jeton-de-recette-pannes";

fn variable(nom: &str) -> Result<u16, Error> {
    Ok(std::env::var(nom)?.parse()?)
}

/// Nombre tiré au hasard sur 64 bits : deux appels ne le partagent pas en pratique.
fn unique() -> Result<u64, Error> {
    let mut octets = [0u8; 8];
    ring::rand::SecureRandom::fill(&ring::rand::SystemRandom::new(), &mut octets)
        .map_err(|_| "Hasard indisponible")?;
    Ok(u64::from_le_bytes(octets))
}

/// API de Toxiproxy et son proxy `imaps`, que le webmail traverse. Le test qui le tient
/// règle seul le proxy, jusqu’à sa fin.
struct Toxiproxy {
    client: reqwest::Client,
    base: String,
    _tour: MutexGuard<'static, ()>,
}

impl Toxiproxy {
    async fn du_banc(client: &reqwest::Client) -> Result<Self, Error> {
        static TOUR: Mutex<()> = Mutex::const_new(());
        let proxy = Self {
            client: client.clone(),
            base: format!("http://127.0.0.1:{}", variable("PLI_BENCH_TOXIPROXY_PORT")?),
            _tour: TOUR.lock().await,
        };
        proxy.retablir().await?;
        Ok(proxy)
    }

    fn port() -> Result<u16, Error> {
        variable("PLI_BENCH_PANNES_IMAPS_PORT")
    }

    async fn poster(&self, chemin: &str, corps: Value) -> Result<(), Error> {
        self.client
            .post(format!("{}{chemin}", self.base))
            .json(&corps)
            .send()
            .await?
            .error_for_status()?;
        Ok(())
    }

    /// Rouvre le proxy, sans retard.
    async fn retablir(&self) -> Result<(), Error> {
        self.poster("/reset", json!({})).await
    }

    /// Ferme les connexions en cours, réponses en route comprises, et refuse les suivantes.
    async fn couper(&self) -> Result<(), Error> {
        self.poster("/proxies/imaps", json!({"enabled": false}))
            .await
    }

    async fn retarder_les_reponses(&self) -> Result<(), Error> {
        let latence = json!({
            "name": "reponses_lentes",
            "type": "latency",
            "stream": "downstream",
            "toxicity": 1.0,
            "attributes": {"latency": RETARD.as_millis() as u64},
        });
        self.poster("/proxies/imaps/toxics", latence).await
    }
}

/// Boîte neuve chez GreenMail, ouverte sans proxy : le test y prépare et y vérifie son courrier.
struct Messagerie {
    adresse: String,
    imap: Imap,
}

impl Messagerie {
    async fn creer(client: &reqwest::Client, nom: &str) -> Result<Self, Error> {
        let adresse = format!("{nom}-{}@recette.test", unique()?);
        let compte = json!({"email": adresse, "login": adresse, "password": SECRET});
        client
            .post(format!(
                "http://127.0.0.1:{}/api/user",
                variable("PLI_BENCH_API_PORT")?
            ))
            .json(&compte)
            .send()
            .await?
            .error_for_status()?;
        let flux = TcpStream::connect(("127.0.0.1", variable("PLI_BENCH_IMAP_PORT")?)).await?;
        let mut imap = async_imap::Client::new(flux);
        imap.read_response().await?.ok_or("Bannière IMAP absente")?;
        let imap = imap
            .login(&adresse, SECRET)
            .await
            .map_err(|(erreur, _)| erreur)?;
        Ok(Self { adresse, imap })
    }

    /// Dépose dans INBOX une lettre de Bob et rend son objet, propre au test.
    async fn deposer(&mut self, nom: &str) -> Result<String, Error> {
        let numero = unique()?;
        let objet = format!("Panne {nom} {numero}");
        let brut = format!(
            "From: bob@recette.test\r\nTo: {}\r\nSubject: {objet}\r\n\
             Message-ID: <panne-{numero}@recette.test>\r\n\r\nÀ classer malgré la panne.\r\n",
            self.adresse
        );
        self.imap.append("INBOX", None, None, brut).await?;
        Ok(objet)
    }

    /// Lettres de cet objet dans le dossier, chez la messagerie.
    async fn compter(&mut self, dossier: &str, objet: &str) -> Result<usize, Error> {
        self.imap.examine(dossier).await?;
        let trouvees = self.imap.uid_search(format!("SUBJECT \"{objet}\"")).await?;
        Ok(trouvees.len())
    }

    /// Attend que la messagerie ait appliqué la commande : la lettre est dans le dossier.
    async fn attendre(&mut self, dossier: &str, objet: &str) -> Result<(), Error> {
        timeout(REPRISE, async {
            while self.compter(dossier, objet).await? == 0 {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            Ok::<_, Error>(())
        })
        .await?
    }
}

/// Webmail du test, avec la session ouverte de la boîte. Son IMAPS passe par le port donné.
struct Webmail {
    service: TestService,
    client: reqwest::Client,
    cookie: String,
}

impl Webmail {
    async fn ouvrir(
        client: &reqwest::Client,
        adresse: &str,
        donnees: &Path,
        imaps: u16,
    ) -> Result<Self, Error> {
        let service = TestService::start(donnees, ADMIN, "1")?;
        install_bench(client, &service.base, ADMIN, imaps).await?;
        let session = client
            .post(format!("{}/api/v1/session", service.base))
            .json(&json!({"address": adresse, "password": SECRET}))
            .send()
            .await?
            .error_for_status()?;
        Ok(Self {
            cookie: session_cookie(&session)?,
            service,
            client: client.clone(),
        })
    }

    fn api(&self, chemin: &str) -> String {
        format!("{}/api/v1/{chemin}", self.service.base)
    }

    async fn lire(&self, chemin: &str, prete: impl Fn(&Value) -> bool) -> Result<Value, Error> {
        attendre(&self.client, &self.api(chemin), &self.cookie, prete).await
    }

    /// Fil de la Réception qui porte cet objet, une fois la lettre importée.
    async fn fil(&self, objet: &str) -> Result<String, Error> {
        let trouver = |page: &Value| -> Option<String> {
            page["nouveaux"]
                .as_array()?
                .iter()
                .find(|fil| fil["objet"] == objet)?["id"]
                .as_str()
                .map(str::to_owned)
        };
        let page = self
            .lire("views/reception", |page| trouver(page).is_some())
            .await?;
        Ok(trouver(&page).ok_or("Fil absent")?)
    }

    /// Identifiant que le webmail donne au dossier de ce chemin.
    async fn dossier(&self, chemin: &str) -> Result<i64, Error> {
        let dossiers = self.lire("folders", |_| true).await?;
        let dossier = dossiers["folders"]
            .as_array()
            .ok_or("Dossiers absents")?
            .iter()
            .find(|dossier| dossier["path"] == chemin)
            .ok_or("Dossier inconnu du webmail")?;
        Ok(dossier["id"].as_i64().ok_or("Identifiant absent")?)
    }

    /// Enregistre l’opération et rend son identifiant.
    async fn operer(&self, mut operation: Value) -> Result<String, Error> {
        let numero = unique()?;
        let id = format!(
            "{:08x}-0000-7000-8000-{:012x}",
            numero >> 48,
            numero & 0xffff_ffff_ffff
        );
        operation["id"] = json!(id);
        self.client
            .post(self.api("operations"))
            .header("cookie", &self.cookie)
            .json(&operation)
            .send()
            .await?
            .error_for_status()?;
        Ok(id)
    }

    async fn etat(&self, id: &str) -> Result<Value, Error> {
        Ok(self.lire(&format!("operations/{id}"), |_| true).await?["etat"].clone())
    }

    /// Attend que le webmail conclue l’opération, après la reprise qui suit une panne.
    async fn conclusion(&self, id: &str) -> Result<Value, Error> {
        let url = self.api(&format!("operations/{id}"));
        let conclue = attendre_pendant(REPRISE, &self.client, &url, &self.cookie, |o| {
            o["etat"] != "en_attente"
        })
        .await?;
        Ok(conclue["etat"].clone())
    }

    /// Dépose un fichier dans « Mes fichiers » et rend la réponse du webmail.
    async fn deposer_fichier(&self, contenu: Vec<u8>) -> Result<reqwest::Response, Error> {
        Ok(self
            .client
            .post(self.api("files"))
            .header("cookie", &self.cookie)
            .header("x-pli-nom", "plan.txt")
            .header("content-type", "text/plain")
            .body(contenu)
            .send()
            .await?)
    }

    async fn nombre_de_fichiers(&self) -> Result<usize, Error> {
        let racine = self.lire("files", |_| true).await?;
        Ok(racine["entrees"]
            .as_array()
            .ok_or("Entrées absentes")?
            .len())
    }

    /// Arrête le webmail et rend son journal.
    fn arreter(self) -> Result<String, Error> {
        self.service.finish()
    }
}

#[tokio::test]
#[ignore = "requiert le banc de pannes (make test-pannes)"]
async fn pannes_coupure_avant_l_acceptation_d_un_archivage() -> Result<(), Error> {
    let client = client()?;
    let proxy = Toxiproxy::du_banc(&client).await?;
    let mut boite = Messagerie::creer(&client, "avant").await?;
    boite.imap.create("Archives").await?;
    let objet = boite.deposer("avant").await?;
    let donnees = tempfile::tempdir()?;
    let webmail =
        Webmail::ouvrir(&client, &boite.adresse, donnees.path(), Toxiproxy::port()?).await?;
    let fil = webmail.fil(&objet).await?;

    // La commande n’atteint jamais la messagerie : le webmail garde l’opération.
    proxy.couper().await?;
    let id = webmail
        .operer(json!({"type": "archiver", "vue": "reception", "cibles": [fil]}))
        .await?;
    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(webmail.etat(&id).await?, "en_attente");
    assert_eq!(boite.compter("INBOX", &objet).await?, 1);

    proxy.retablir().await?;
    assert_eq!(webmail.conclusion(&id).await?, "confirmee");
    assert_eq!(boite.compter("Archives", &objet).await?, 1);
    assert_eq!(boite.compter("INBOX", &objet).await?, 0);
    let journal = webmail.arreter()?;
    assert!(journal.contains("Opérations en attente à reprendre"));
    Ok(())
}

#[tokio::test]
#[ignore = "requiert le banc de pannes (make test-pannes)"]
async fn pannes_coupure_apres_l_acceptation_d_un_archivage() -> Result<(), Error> {
    let client = client()?;
    let proxy = Toxiproxy::du_banc(&client).await?;
    let mut boite = Messagerie::creer(&client, "apres").await?;
    boite.imap.create("Archives").await?;
    let objet = boite.deposer("apres").await?;
    let donnees = tempfile::tempdir()?;
    let webmail =
        Webmail::ouvrir(&client, &boite.adresse, donnees.path(), Toxiproxy::port()?).await?;
    let fil = webmail.fil(&objet).await?;

    // La messagerie range la lettre ; sa réponse, retenue dans le proxy, se perd à la coupure.
    proxy.retarder_les_reponses().await?;
    let id = webmail
        .operer(json!({"type": "archiver", "vue": "reception", "cibles": [fil]}))
        .await?;
    boite.attendre("Archives", &objet).await?;
    proxy.couper().await?;
    // La lettre est rangée chez la messagerie, mais le webmail attend encore sa réponse.
    assert_eq!(boite.compter("Archives", &objet).await?, 1);
    assert_eq!(webmail.etat(&id).await?, "en_attente");

    proxy.retablir().await?;
    assert_eq!(webmail.conclusion(&id).await?, "confirmee");
    assert_eq!(boite.compter("Archives", &objet).await?, 1);
    assert_eq!(boite.compter("INBOX", &objet).await?, 0);
    webmail.arreter()?;
    Ok(())
}

#[tokio::test]
#[ignore = "requiert le banc de pannes (make test-pannes)"]
async fn pannes_coupure_apres_l_acceptation_d_une_copie() -> Result<(), Error> {
    let client = client()?;
    let proxy = Toxiproxy::du_banc(&client).await?;
    let mut boite = Messagerie::creer(&client, "copie").await?;
    boite.imap.create("Classeur").await?;
    let objet = boite.deposer("copie").await?;
    let donnees = tempfile::tempdir()?;
    let webmail =
        Webmail::ouvrir(&client, &boite.adresse, donnees.path(), Toxiproxy::port()?).await?;
    let fil = webmail.fil(&objet).await?;
    let classeur = webmail.dossier("Classeur").await?;

    proxy.retarder_les_reponses().await?;
    let copie =
        json!({"type": "copier", "vue": "reception", "cibles": [fil], "destination": classeur});
    let id = webmail.operer(copie).await?;
    boite.attendre("Classeur", &objet).await?;
    proxy.couper().await?;
    assert_eq!(boite.compter("Classeur", &objet).await?, 1);
    assert_eq!(webmail.etat(&id).await?, "en_attente");

    // La reprise ne copie pas une seconde fois la lettre déjà copiée.
    proxy.retablir().await?;
    assert_eq!(webmail.conclusion(&id).await?, "confirmee");
    assert_eq!(boite.compter("Classeur", &objet).await?, 1);
    assert_eq!(boite.compter("INBOX", &objet).await?, 1);
    webmail.arreter()?;
    Ok(())
}

#[tokio::test]
#[ignore = "requiert le banc de pannes (make test-pannes)"]
async fn pannes_dossier_supprime_ailleurs_pendant_un_deplacement_en_attente() -> Result<(), Error> {
    let client = client()?;
    let proxy = Toxiproxy::du_banc(&client).await?;
    let mut boite = Messagerie::creer(&client, "dossier").await?;
    boite.imap.create("Projets").await?;
    let objet = boite.deposer("dossier").await?;
    let donnees = tempfile::tempdir()?;
    let webmail =
        Webmail::ouvrir(&client, &boite.adresse, donnees.path(), Toxiproxy::port()?).await?;
    let fil = webmail.fil(&objet).await?;
    let projets = webmail.dossier("Projets").await?;

    proxy.couper().await?;
    let deplacement =
        json!({"type": "deplacer", "vue": "reception", "cibles": [fil], "destination": projets});
    let id = webmail.operer(deplacement).await?;
    // Un autre appareil supprime le dossier pendant que le déplacement attend.
    boite.imap.delete("Projets").await?;

    proxy.retablir().await?;
    assert_eq!(webmail.conclusion(&id).await?, "refusee");
    assert_eq!(boite.compter("INBOX", &objet).await?, 1);
    // La lettre retrouve sa place dans la Réception du webmail.
    assert_eq!(webmail.fil(&objet).await?, fil);
    webmail.arreter()?;
    Ok(())
}

/// Remplit le volume jusqu’au dernier octet libre.
fn remplir(chemin: &Path) -> Result<(), Error> {
    use std::io::Write;
    let mut fichier = std::fs::File::create(chemin)?;
    let bloc = vec![0u8; 64 * 1024];
    loop {
        match fichier.write_all(&bloc).and_then(|()| fichier.sync_all()) {
            Ok(()) => {}
            Err(plein) if plein.kind() == std::io::ErrorKind::StorageFull => return Ok(()),
            Err(panne) => return Err(panne.into()),
        }
    }
}

#[tokio::test]
#[ignore = "requiert le banc de pannes (make test-pannes)"]
async fn pannes_disque_plein_refuse_un_fichier_sans_corrompre_la_base() -> Result<(), Error> {
    let client = client()?;
    let boite = Messagerie::creer(&client, "disque").await?;
    // Le répertoire de données du webmail vit sur le petit tmpfs du banc de pannes.
    let volume = PathBuf::from(std::env::var("PLI_PANNES_DISQUE")?);
    let donnees = tempfile::tempdir_in(&volume)?;
    let imaps = variable("PLI_BENCH_IMAPS_PORT")?;
    let webmail = Webmail::ouvrir(&client, &boite.adresse, donnees.path(), imaps).await?;
    let remplissage = volume.join(format!("remplissage-{}", unique()?));
    remplir(&remplissage)?;

    let refus = webmail.deposer_fichier(vec![b'x'; 64 * 1024]).await?;
    assert_eq!(refus.status(), reqwest::StatusCode::INSUFFICIENT_STORAGE);
    assert_eq!(refus.json::<Value>().await?["code"], "disque_plein");
    // Le webmail lit toujours, et rien ne reste du fichier refusé.
    assert_eq!(webmail.nombre_de_fichiers().await?, 0);

    std::fs::remove_file(&remplissage)?;
    webmail
        .deposer_fichier(vec![b'x'; 64 * 1024])
        .await?
        .error_for_status()?;
    assert_eq!(webmail.nombre_de_fichiers().await?, 1);
    webmail.arreter()?;
    let base = rusqlite::Connection::open(donnees.path().join("webmail.db"))?;
    let verdict: String = base.query_row("PRAGMA integrity_check", [], |r| r.get(0))?;
    assert_eq!(verdict, "ok");
    Ok(())
}
