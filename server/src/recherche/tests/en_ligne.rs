use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::{TcpListener, TcpStream},
    sync::mpsc,
};

use super::*;
use crate::{
    AdminConfig,
    lecture::VERSION_DU_RENDU,
    session::{SessionConfig, encrypt},
    test_support::tls_acceptor,
};

fn config() -> SessionConfig {
    SessionConfig::parse(Some(&hex::encode([42; 32])), "300").expect("clé de recette")
}

/// Application dont la messagerie d’Alice écoute sur `port`, avec la clé de son secret.
/// Les comptes arrivent après le routeur : aucune synchronisation ne démarre.
fn application(port: u16) -> Result<(TestApp, Router), Error> {
    let app = TestApp::new()?;
    let router = crate::http::router(app.db.clone(), AdminConfig::new(None, true), config())?;
    let cle = config().key.expect("clé de recette");
    let secret = encrypt(&cle, 1, "alice@recette.test", "secret".to_owned())?;
    let db = app.db.writer()?;
    db.execute_batch(BOITES_DE_TEST)?;
    db.execute(
        "UPDATE server_profiles SET imap_port=?1,domains='[\"recette.test\"]'",
        [port],
    )?;
    db.execute(
        "UPDATE accounts SET encrypted_secret=?1 WHERE id=1",
        [secret],
    )?;
    db.execute(
        "INSERT INTO sessions VALUES(?1,1,unixepoch()+3600)",
        [digest(&SHA256, &jeton(1)).as_ref()],
    )?;
    // Réception d’Alice : 4 et 6 ont leur rendu à jour, seul 4 parle de tondeuse ; 3, 5 et
    // 7 attendent encore leur texte. Bob a aussi sa tondeuse.
    for (uid, fil) in [
        (3, "fil-3"),
        (4, "fil-4"),
        (5, "fil-5"),
        (6, "fil-6"),
        (7, "fil-7"),
    ] {
        lettre(&db, 1, uid, fil, "noa@recette.test", "Nouvelles")?;
    }
    texte(&db, 1, 4, "La tondeuse est réparée cet été.")?;
    for uid in [4, 6] {
        db.execute(
            "INSERT INTO message_bodies VALUES(1,1,1,?1,?2,'{}')",
            params![uid, VERSION_DU_RENDU],
        )?;
    }
    lettre(&db, 3, 1, "fil-bob", "noa@recette.test", "Tondeuse de Bob")?;
    drop(db);
    Ok((app, router))
}

/// Taille d’un littéral annoncé en fin de ligne (`{4}`).
fn litteral(ligne: &[u8]) -> Option<usize> {
    let texte = std::str::from_utf8(ligne).ok()?;
    texte.strip_suffix('}')?.rsplit_once('{')?.1.parse().ok()
}

/// Commande complète : chaque littéral suit son annonce, après un `+`.
async fn commande<S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin>(
    io: &mut BufReader<S>,
) -> Option<String> {
    let mut texte = Vec::new();
    loop {
        let mut ligne = Vec::new();
        if io.read_until(b'\n', &mut ligne).await.ok()? == 0 {
            return None;
        }
        let ligne = ligne.strip_suffix(b"\r\n").unwrap_or(&ligne);
        texte.extend_from_slice(ligne);
        let Some(taille) = litteral(ligne) else {
            return String::from_utf8(texte).ok();
        };
        io.write_all(b"+ suite\r\n").await.ok()?;
        io.flush().await.ok()?;
        let mut octets = vec![0; taille];
        io.read_exact(&mut octets).await.ok()?;
        texte.push(b'+');
        texte.extend_from_slice(&octets);
    }
}

/// Une connexion : la génération annoncée de chaque dossier (`None` : refusé) et les UID
/// que rend toute recherche. Chaque commande reçue est transmise au test.
async fn connexion(
    socket: TcpStream,
    generations: &[(&str, Option<u32>)],
    commandes: mpsc::UnboundedSender<String>,
) {
    let mut io = BufReader::new(tls_acceptor().accept(socket).await.expect("TLS"));
    io.write_all(b"* OK recette\r\n").await.expect("accueil");
    while let Some(ligne) = commande(&mut io).await {
        let (etiquette, recue) = ligne.split_once(' ').expect("commande étiquetée");
        let _ = commandes.send(recue.to_owned());
        let examen = generations
            .iter()
            .find(|(chemin, _)| recue == format!("EXAMINE \"{chemin}\""));
        let reponse = match (examen, recue) {
            (Some((_, Some(generation))), _) => format!(
                "* OK [UIDVALIDITY {generation}] valable\r\n{etiquette} OK [READ-ONLY] fait\r\n"
            ),
            (Some((_, None)), _) => format!("{etiquette} NO dossier inconnu\r\n"),
            (None, "LOGOUT") => format!("* BYE fin\r\n{etiquette} OK fait\r\n"),
            (None, _) if recue.starts_with("UID SEARCH") => {
                format!("* SEARCH 3 5 6 7 99\r\n{etiquette} OK fait\r\n")
            }
            (None, _) => format!("{etiquette} OK fait\r\n"),
        };
        io.write_all(reponse.as_bytes()).await.expect("réponse");
        io.flush().await.expect("envoi");
    }
}

async fn messagerie(
    generations: &'static [(&'static str, Option<u32>)],
) -> (u16, mpsc::UnboundedReceiver<String>) {
    let ecoute = TcpListener::bind("127.0.0.1:0").await.expect("port libre");
    let port = ecoute.local_addr().expect("adresse").port();
    let (commandes, recues) = mpsc::unbounded_channel();
    tokio::spawn(async move {
        while let Ok((socket, _)) = ecoute.accept().await {
            tokio::spawn(connexion(socket, generations, commandes.clone()));
        }
    });
    (port, recues)
}

/// Commandes reçues depuis la dernière lecture, sans celles de la connexion.
fn recues(commandes: &mut mpsc::UnboundedReceiver<String>) -> Vec<String> {
    std::iter::from_fn(|| commandes.try_recv().ok())
        .filter(|c| c.starts_with("EXAMINE") || c.starts_with("UID") || c == "LOGOUT")
        .collect()
}

const TONDEUSE_ETE: &str =
    "/api/v1/search?requete=tondeuse&texte=%C3%A9t%C3%A9&avant=650&perimetre=reception";

#[tokio::test]
async fn la_messagerie_complete_les_lettres_sans_texte_indexe() -> Result<(), Error> {
    let (port, mut commandes) = messagerie(&[("INBOX", Some(1))]).await;
    let (_app, router) = application(port)?;
    let (statut, locale) = appeler(&router, TONDEUSE_ETE, Some(1)).await?;
    assert_eq!(statut, StatusCode::OK, "{locale}");
    assert_eq!(fils(&locale), ["fil-4"]);
    assert_eq!(locale["en_ligne"], Value::Null);
    assert!(recues(&mut commandes).is_empty());
    let (statut, complete) =
        appeler(&router, &format!("{TONDEUSE_ETE}&en_ligne=1"), Some(1)).await?;
    assert_eq!(statut, StatusCode::OK, "{complete}");
    // 3 et 5 viennent de la messagerie ; 6 a déjà son texte indexé, 7 est trop récente
    // et 99 inconnue de Pli. La lettre 4 n’apparaît qu’une fois.
    assert_eq!(fils(&complete), ["fil-5", "fil-4", "fil-3"]);
    assert_eq!(complete["resultats"][0]["distant"], true);
    assert_eq!(complete["resultats"][1]["distant"], Value::Null);
    assert_eq!(complete["en_ligne"], "complete");
    assert_eq!(
        recues(&mut commandes),
        [
            "EXAMINE \"INBOX\"",
            "UID SEARCH CHARSET UTF-8 TEXT \"tondeuse\" BODY {5}+été BEFORE 2-Jan-1970",
            "LOGOUT",
        ]
    );
    Ok(())
}

#[tokio::test]
async fn une_messagerie_injoignable_laisse_les_resultats_de_l_index() -> Result<(), Error> {
    let port = {
        let ecoute = TcpListener::bind("127.0.0.1:0").await?;
        ecoute.local_addr()?.port()
    };
    let (_app, router) = application(port)?;
    let (statut, corps) = appeler(&router, &format!("{TONDEUSE_ETE}&en_ligne=1"), Some(1)).await?;
    assert_eq!(statut, StatusCode::OK, "{corps}");
    assert_eq!(fils(&corps), ["fil-4"]);
    assert_eq!(corps["en_ligne"], "indisponible");
    Ok(())
}

#[tokio::test]
async fn ne_cherche_que_dans_les_dossiers_reconnus_aux_lettres_sans_texte() -> Result<(), Error> {
    let (port, mut commandes) = messagerie(&[
        ("INBOX", Some(1)),
        ("Atelier", Some(9)),
        ("Disparu", None),
        ("Classé", Some(1)),
    ])
    .await;
    let (app, router) = application(port)?;
    {
        let db = app.db.writer()?;
        db.execute_batch(
            "UPDATE folders SET uidnext=9 WHERE id=2;
             INSERT INTO folders(id,account_id,remote_path,role,uidvalidity,uidnext)
             VALUES (4,1,'Disparu',NULL,1,9),(5,1,'Classé',NULL,1,9);",
        )?;
        // Renuméroté sur la messagerie, Atelier ne rend pas sa lettre 5 ; Disparu n’existe
        // plus ; Classé a tout son texte indexé et n’est pas parcouru.
        lettre(&db, 2, 5, "fil-atelier", "noa@recette.test", "Atelier")?;
        lettre(&db, 4, 3, "fil-disparu", "noa@recette.test", "Disparu")?;
        lettre(&db, 5, 5, "fil-classe", "noa@recette.test", "Classé")?;
        db.execute(
            "INSERT INTO message_bodies VALUES(1,5,1,5,?1,'{}')",
            [VERSION_DU_RENDU],
        )?;
    }
    let (statut, corps) = appeler(
        &router,
        "/api/v1/search?requete=tondeuse&perimetre=tout&en_ligne=1",
        Some(1),
    )
    .await?;
    assert_eq!(statut, StatusCode::OK, "{corps}");
    assert_eq!(fils(&corps), ["fil-7", "fil-5", "fil-4", "fil-3"]);
    assert_eq!(corps["en_ligne"], "complete");
    assert_eq!(
        recues(&mut commandes),
        [
            "EXAMINE \"INBOX\"",
            "UID SEARCH TEXT \"tondeuse\"",
            "EXAMINE \"Atelier\"",
            "EXAMINE \"Disparu\"",
            "LOGOUT",
        ]
    );
    Ok(())
}

#[tokio::test]
async fn exclure_un_mot_au_dela_de_l_extrait_respecte_la_verification_imap() -> Result<(), Error> {
    let (port, _commandes) = messagerie(&[("INBOX", Some(1))]).await;
    let (app, router) = application(port)?;
    lettre(
        &*app.db.writer()?,
        1,
        2,
        "fil-2",
        "noa@recette.test",
        "Nouvelles",
    )?;
    let p = "perimetre=reception&sans=rouge";
    let index = chercher(&router, "nouvelles", p).await?;
    assert!(fils(&index).contains(&"fil-2"));
    let complet = chercher(&router, "nouvelles", &format!("{p}&en_ligne=1")).await?;
    assert_eq!(complet["en_ligne"], "complete");
    // Les lettres 6 et 4 sont indexées. Seuls les UID confirmés par IMAP
    // complètent cette liste pour la génération courante du dossier.
    assert_eq!(
        fils(&complet),
        ["fil-7", "fil-6", "fil-5", "fil-4", "fil-3"]
    );
    Ok(())
}
