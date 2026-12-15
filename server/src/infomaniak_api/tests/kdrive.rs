//! kDrive contre la fausse API, puis une redirection vers un autre hôte.
use serde_json::json;
use tokio::net::TcpListener;

use super::{JETON, client, fausse, reponse, serveur_brut};
use crate::infomaniak_api::{
    Echec, Refus,
    fausse::kdrive::{DRIVE, devis},
};

fn noms(page: &crate::infomaniak_api::kdrive::PageKdrive) -> Vec<&str> {
    page.elements.iter().map(|e| e.name.as_str()).collect()
}

/// Pilote le kDrive par la route de pilotage de la fausse API.
async fn piloter(fausse: &crate::infomaniak_api::fausse::FausseApi, corps: serde_json::Value) {
    use tower::ServiceExt;
    let requete = axum::http::Request::builder()
        .method("PUT")
        .uri("/pilotage/kdrive")
        .header("content-type", "application/json")
        .body(axum::body::Body::from(corps.to_string()))
        .unwrap();
    let reponse = fausse.router().oneshot(requete).await.unwrap();
    assert_eq!(reponse.status(), axum::http::StatusCode::NO_CONTENT);
}

#[tokio::test]
async fn lit_parcourt_puis_telecharge_un_fichier_du_kdrive() {
    let (fausse, url) = fausse().await;
    let api = client(&url);
    let kdrive = api.kdrive(DRIVE, JETON);
    assert_eq!(
        kdrive.lire().await.map(|d| d.name),
        Ok("kDrive de la recette".into())
    );
    // Dossiers d’abord, par nom, deux par page : le curseur mène à la suite.
    let premiere = kdrive.lister(1, None).await.unwrap();
    assert_eq!(noms(&premiere), ["Archives", "Documents"]);
    assert!(premiere.elements.iter().all(|e| e.est_dossier()));
    let suite = premiere.suite.clone().expect("une page suivante");
    let seconde = kdrive.lister(1, Some(&suite)).await.unwrap();
    assert_eq!(noms(&seconde), ["notes.txt"]);
    assert_eq!(seconde.suite, None);
    let documents = kdrive.lister(2, None).await.unwrap();
    assert_eq!(noms(&documents), ["devis-kdrive.pdf", "outil.exe"]);

    let devis_kdrive = kdrive.element(5).await.unwrap();
    assert_eq!(
        (
            devis_kdrive.size,
            devis_kdrive.mime_type.as_deref(),
            devis_kdrive.signale()
        ),
        (Some(devis().len() as u64), Some("application/pdf"), false)
    );
    assert!(kdrive.element(6).await.unwrap().signale());
    assert!(kdrive.element(2).await.unwrap().est_dossier());

    let dossier = tempfile::tempdir().unwrap();
    let vers = dossier.path().join("devis.pdf");
    kdrive
        .telecharger(5, &vers, devis().len() as u64)
        .await
        .unwrap();
    assert_eq!(std::fs::read(&vers).unwrap(), devis());
    // Le devis porte chaque valeur d’octet, nul compris : le flux les rend toutes.
    let octets: std::collections::HashSet<u8> = std::fs::read(&vers).unwrap().into_iter().collect();
    assert_eq!(octets.len(), 256);
    assert_eq!(fausse.telechargements_kdrive(), 1);
    // Un contenu plus long ou plus court que la taille annoncée est refusé.
    for taille in [devis().len() as u64 - 1, devis().len() as u64 + 1] {
        assert!(matches!(
            kdrive.telecharger(5, &vers, taille).await,
            Err(Echec::Refus(Refus::Indisponible))
        ));
    }
    // Un dossier ne se télécharge pas.
    assert!(matches!(
        kdrive.telecharger(2, &vers, 0).await,
        Err(Echec::Refus(Refus::Introuvable))
    ));
}

#[tokio::test]
async fn nomme_un_kdrive_inconnu_un_jeton_revoque_ou_un_service_en_panne() {
    let (fausse, url) = fausse().await;
    let api = client(&url);
    assert_eq!(
        api.kdrive(DRIVE + 1, JETON).lire().await,
        Err(Refus::Introuvable)
    );
    assert_eq!(
        api.kdrive(DRIVE, "autre-jeton").lire().await,
        Err(Refus::Jeton)
    );
    let kdrive = api.kdrive(DRIVE, JETON);
    assert_eq!(kdrive.element(404).await, Err(Refus::Introuvable));
    assert_eq!(kdrive.lister(5, None).await, Err(Refus::Introuvable));
    piloter(&fausse, json!({ "panne": true })).await;
    assert_eq!(kdrive.lister(1, None).await, Err(Refus::Indisponible));
    piloter(&fausse, json!({ "panne": false, "revoque": true })).await;
    assert_eq!(kdrive.lire().await, Err(Refus::Jeton));
    let dossier = tempfile::tempdir().unwrap();
    assert!(matches!(
        kdrive.telecharger(5, &dossier.path().join("x"), 1).await,
        Err(Echec::Refus(Refus::Jeton))
    ));
    piloter(&fausse, json!({ "revoque": false })).await;
    assert!(kdrive.lire().await.is_ok());
}

#[tokio::test]
async fn ne_donne_jamais_le_jeton_a_l_hote_d_une_redirection() {
    let stockage = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let ailleurs = format!(
        "http://{}/contenu/5?signature=1",
        stockage.local_addr().unwrap()
    );
    let lu_par_le_stockage = serveur_brut(stockage, None, reponse("200 OK", b"abc"));
    let api_ecoute = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let url = format!("http://{}", api_ecoute.local_addr().unwrap());
    let redirection = format!(
        "HTTP/1.1 302 Found\r\nlocation: {ailleurs}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"
    );
    let lu_par_l_api = serveur_brut(api_ecoute, None, redirection.into_bytes());
    let dossier = tempfile::tempdir().unwrap();
    let vers = dossier.path().join("contenu");
    client(&url)
        .kdrive(DRIVE, JETON)
        .telecharger(5, &vers, 3)
        .await
        .unwrap();
    assert_eq!(std::fs::read(&vers).unwrap(), b"abc");
    let api = lu_par_l_api.await.unwrap().to_ascii_lowercase();
    assert!(
        api.starts_with(&format!(
            "get /2/drive/{DRIVE}/files/5/download http/1.1\r\n"
        )) && api.contains(&format!("\r\nauthorization: bearer {JETON}\r\n")),
        "{api}"
    );
    let lu = lu_par_le_stockage.await.unwrap().to_ascii_lowercase();
    assert!(
        lu.starts_with("get /contenu/5?signature=1 http/1.1\r\n"),
        "{lu}"
    );
    assert!(!lu.contains("authorization"), "{lu}");
}

/// Des hôtes qui se renvoient l’un à l’autre : `sauts` redirections, puis le contenu.
/// Rend l’adresse du premier, qui tient lieu d’API.
async fn chaine_de_redirections(sauts: usize) -> String {
    let mut suivant: Option<String> = None;
    for _ in 0..=sauts {
        let ecoute = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let adresse = format!("http://{}", ecoute.local_addr().unwrap());
        let brute = match &suivant {
            None => reponse("200 OK", b"abc"),
            Some(lieu) => format!(
                "HTTP/1.1 302 Found\r\nlocation: {lieu}/contenu\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"
            )
            .into_bytes(),
        };
        drop(serveur_brut(ecoute, None, brute));
        suivant = Some(adresse);
    }
    suivant.unwrap()
}

#[tokio::test]
async fn suit_trois_redirections_et_refuse_la_quatrieme() {
    let dossier = tempfile::tempdir().unwrap();
    let vers = dossier.path().join("contenu");
    let trois = chaine_de_redirections(3).await;
    client(&trois)
        .kdrive(DRIVE, JETON)
        .telecharger(5, &vers, 3)
        .await
        .unwrap();
    assert_eq!(std::fs::read(&vers).unwrap(), b"abc");
    let quatre = chaine_de_redirections(4).await;
    assert!(matches!(
        client(&quatre)
            .kdrive(DRIVE, JETON)
            .telecharger(5, &vers, 3)
            .await,
        Err(Echec::Refus(Refus::Indisponible))
    ));
}
