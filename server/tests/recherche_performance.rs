//! Budget de la recherche : la première page arrive en moins de 300 ms sur 100 000
//! lettres fictives, index chaud. Lent, donc lancé à la demande :
//! `cargo test --release --manifest-path server/Cargo.toml --test recherche_performance -- --ignored --nocapture`
use std::{
    io::{BufRead, BufReader},
    process::{Child, Command, Stdio},
    time::{Duration, Instant},
};

use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use ring::digest::{SHA256, digest};
use rusqlite::{Connection, params};
use webmail_server::Error;

const BUDGET: Duration = Duration::from_millis(300);
const MOTS: &str = "facture réunion projet contrat livraison commande paiement relance rendez-vous \
    dossier rapport budget planning équipe client fournisseur devis offre stage congés vacances \
    anniversaire photo voyage train hôtel billet réservation banque impôts assurance mutuelle \
    médecin école cantine mairie association concert musée théâtre cinéma livre lecture jardin \
    cuisine recette marché vélo course";
const COURANTS: &str = "le la les de des du un une et à en pour avec sur dans par";
const NOMS: [&str; 10] = [
    "Dupont", "Martin", "Bernard", "Thomas", "Petit", "Robert", "Richard", "Durand", "Leroy",
    "Moreau",
];

struct Serveur(Child);

impl Drop for Serveur {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// Suite pseudo-aléatoire reproductible.
struct Tirage(u64);

impl Tirage {
    fn suivant(&mut self, borne: usize) -> usize {
        self.0 = self
            .0
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1);
        ((self.0 >> 33) % borne as u64) as usize
    }

    fn phrase(&mut self, mots: usize) -> String {
        let pleins: Vec<&str> = MOTS.split_whitespace().collect();
        let courants: Vec<&str> = COURANTS.split_whitespace().collect();
        (0..mots)
            .map(|_| match self.suivant(2) {
                0 => courants[self.suivant(courants.len())],
                _ => pleins[self.suivant(pleins.len())],
            })
            .collect::<Vec<_>>()
            .join(" ")
    }
}

/// Alice : 80 000 lettres en Réception, dont les 10 000 dernières passent par le tri,
/// et 20 000 aux Archives ; 8 000 de ses lettres ont leur texte. Bob : 10 000 lettres.
fn garnir(db: &mut Connection, jeton: &[u8]) -> Result<(), Error> {
    let tx = db.transaction()?;
    tx.execute_batch(
        "DROP TRIGGER list_message_insert;
         DROP TRIGGER import_message_counted;
         INSERT INTO server_profiles VALUES(1,'Banc','127.0.0.1',9,'implicit','127.0.0.1',9,'implicit','[]',1,1);
         INSERT INTO users VALUES(1),(2);
         INSERT INTO accounts VALUES(1,1,'alice@recette.test',1,x''),(2,2,'bob@recette.test',1,x'');
         INSERT INTO folders(id,account_id,remote_path,role,uidvalidity,uidnext) VALUES
             (1,1,'INBOX','inbox',1,200000),(2,1,'Archives','archive',1,200000),
             (3,2,'INBOX','inbox',1,200000);
         INSERT INTO inbox_markers VALUES(1,1,70001),(2,1,200000);",
    )?;
    tx.execute(
        "INSERT INTO sessions VALUES(?1,1,unixepoch()+3600)",
        [digest(&SHA256, jeton).as_ref()],
    )?;
    let mut tirage = Tirage(42);
    let expediteurs: Vec<String> = (0..2000)
        .map(|n| format!("{}.{n}@exemple.test", NOMS[n % NOMS.len()].to_lowercase()))
        .collect();
    {
        let mut decision = tx.prepare(
            "INSERT INTO sender_decisions(account_id,address,state,destination) VALUES(1,?1,?2,?3)",
        )?;
        for adresse in &expediteurs {
            let (etat, destination) = match tirage.suivant(10) {
                0 | 1 => ("en_attente", "reception"),
                2 => ("refuse", "reception"),
                3 | 4 => ("accepte", "flux"),
                _ => ("accepte", "reception"),
            };
            decision.execute(params![adresse, etat, destination])?;
        }
        let mut lettre = tx.prepare(
            "INSERT INTO messages(account_id,folder_id,uidvalidity,uid,message_id,sender_address,
             sender_name,recipients,subject,sent_at,received_at,flags,size,has_attachments,snippet,
             thread_id) VALUES(?1,?2,1,?3,?4,?5,?6,
             '{\"to\":[{\"address\":\"alice@recette.test\",\"name\":\"Alice\"}],\"cc\":[],\"bcc\":[]}',
             ?7,?8,?8,'[]',1000,0,?9,?10)",
        )?;
        let (mut fil, mut reste, mut date) = (0, 0, 1_600_000_000_i64);
        for (compte, dossier, nombre) in [(1, 1, 80_000), (1, 2, 20_000), (2, 3, 10_000)] {
            for uid in 1..=nombre {
                if reste == 0 {
                    fil += 1;
                    reste = 1 + tirage.suivant(5);
                }
                reste -= 1;
                date += 10 + tirage.suivant(290) as i64;
                let adresse = &expediteurs[tirage.suivant(expediteurs.len())];
                let nom = NOMS[tirage.suivant(NOMS.len())];
                let mots = 3 + tirage.suivant(6);
                let objet = tirage.phrase(mots);
                let extrait = tirage.phrase(15);
                lettre.execute(params![
                    compte,
                    dossier,
                    uid,
                    format!("<{fil}-{uid}@x>"),
                    adresse,
                    nom,
                    objet,
                    date,
                    extrait,
                    format!("{compte}/fil/{fil}")
                ])?;
            }
        }
        let mut texte = tx.prepare(
            "UPDATE message_search SET body=?2 WHERE rowid=(SELECT rowid FROM messages
             WHERE (account_id,folder_id,uidvalidity,uid)=(1,1,1,?1))",
        )?;
        for uid in (1..=80_000).step_by(10) {
            texte.execute(params![uid, tirage.phrase(80)])?;
        }
    }
    tx.commit()?;
    db.execute_batch("INSERT INTO message_search(message_search) VALUES('optimize')")?;
    Ok(())
}

#[tokio::test]
#[ignore = "mesure de performance sur 100 000 lettres : à lancer en mode release"]
async fn la_premiere_page_arrive_en_moins_de_300_ms_sur_100_000_lettres() -> Result<(), Error> {
    let dossier = tempfile::tempdir()?;
    let mut serveur = Serveur(
        Command::new(env!("CARGO_BIN_EXE_webmail-server"))
            .env("WEBMAIL_LISTEN", "127.0.0.1:0")
            .env("WEBMAIL_DATA_DIR", dossier.path())
            .env("WEBMAIL_SECRET_KEY", hex::encode([42; 32]))
            .env("NO_COLOR", "1")
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?,
    );
    let mut annonce = String::new();
    BufReader::new(serveur.0.stdout.take().ok_or("Sortie du serveur absente")?)
        .read_line(&mut annonce)?;
    let (_, adresse) = annonce
        .trim_end()
        .rsplit_once("address=")
        .ok_or("Adresse absente")?;
    let jeton = [7u8; 32];
    let debut = Instant::now();
    garnir(
        &mut Connection::open(dossier.path().join("webmail.db"))?,
        &jeton,
    )?;
    println!("100 000 lettres indexées en {:?}", debut.elapsed());
    let client = reqwest::Client::new();
    let cookie = format!("__Host-pli_session={}", hex::encode(jeton));
    let mut pire = Duration::ZERO;
    for (saisie, perimetre) in [
        ("facture", "reception"),
        ("réunion projet", "reception"),
        ("devis cantine théâtre", "reception"),
        ("dupont", "reception"),
        ("fact", "reception"),
        ("facture", "dossier/1"),
        ("facture", "dossier/2"),
        ("facture", "flux"),
        ("le", "reception"),
    ] {
        let url = format!(
            "http://{adresse}/api/v1/search?requete={}&perimetre={perimetre}",
            utf8_percent_encode(saisie, NON_ALPHANUMERIC)
        );
        let mut durees = Vec::new();
        // Le premier passage chauffe l’index, les suivants sont mesurés.
        for _ in 0..6 {
            let debut = Instant::now();
            let reponse = client.get(&url).header("Cookie", &cookie).send().await?;
            assert_eq!(reponse.status(), reqwest::StatusCode::OK);
            let corps: serde_json::Value = reponse.json().await?;
            durees.push(debut.elapsed());
            assert!(corps["resultats"].as_array().is_some_and(|r| !r.is_empty()));
        }
        let mesure = durees[1..].iter().max().copied().unwrap_or_default();
        println!("{saisie:24} {perimetre:10} {mesure:?}");
        pire = pire.max(mesure);
    }
    assert!(
        pire < BUDGET,
        "première page en {pire:?}, au-delà de {BUDGET:?}"
    );
    Ok(())
}
