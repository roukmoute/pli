use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Request, StatusCode, header::COOKIE},
};
use ring::digest::{SHA256, digest};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use tower::ServiceExt;

use crate::{
    Error,
    test_support::{BOITES_DE_TEST, TestApp},
};

fn jeton(compte: u8) -> [u8; 32] {
    [compte; 32]
}

/// Boîtes d’Alice (compte 1 : réception 1, Atelier 2, Corbeille 4, Indésirables 5,
/// Brouillons 6) et de Bob (compte 2 : réception 3), chacune avec sa session.
fn boites() -> Result<(TestApp, Router), Error> {
    let app = TestApp::new()?;
    {
        let db = app.db.writer()?;
        db.execute_batch(BOITES_DE_TEST)?;
        db.execute_batch(
            "INSERT INTO folders(id,account_id,remote_path,role,uidvalidity,uidnext) VALUES
                (4,1,'Trash','trash',1,1),(5,1,'Junk','junk',1,1),(6,1,'Drafts','drafts',1,1)",
        )?;
        for compte in [1u8, 2] {
            db.execute(
                "INSERT INTO sessions VALUES(?1,?2,unixepoch()+3600)",
                params![digest(&SHA256, &jeton(compte)).as_ref(), compte],
            )?;
        }
    }
    let router = app.router();
    Ok((app, router))
}

/// Lettre d’un expéditeur, reçue à cette date.
fn lettre(
    db: &Connection,
    (compte, dossier, uid): (i64, i64, i64),
    expediteur: (&str, Option<&str>),
    date: i64,
) -> rusqlite::Result<usize> {
    db.execute(
        "INSERT INTO messages(account_id,folder_id,uidvalidity,uid,thread_id,sender_address,
             sender_name,subject,received_at,recipients,flags,size,has_attachments,snippet)
         VALUES(?1,?2,1,?3,'fil-'||?2||'-'||?3,?4,?5,'Objet',?6,'{}','[]',1,1,'')",
        params![compte, dossier, uid, expediteur.0, expediteur.1, date],
    )
}

fn piece(
    db: &Connection,
    (compte, dossier, uid): (i64, i64, i64),
    partie: &str,
    (nom, mime, famille, taille): (&str, &str, &str, i64),
) -> rusqlite::Result<usize> {
    db.execute(
        "INSERT INTO message_attachments(account_id,folder_id,uidvalidity,uid,part,name,mime,family,size)
         VALUES(?1,?2,1,?3,?4,?5,?6,?7,?8)",
        params![compte, dossier, uid, partie, nom, mime, famille, taille],
    )
}

const CAISSE: (&str, Option<&str>) = ("caisse@recette.test", Some("Caisse"));
const NOA: (&str, Option<&str>) = ("noa@recette.test", None);

/// Pièces lisibles d’Alice : un reçu et un timbre de la caisse, un plan de Noa. Les autres
/// ne doivent jamais paraître.
fn garnir(db: &Connection) -> rusqlite::Result<()> {
    lettre(db, (1, 1, 1), CAISSE, 100)?;
    piece(
        db,
        (1, 1, 1),
        "2",
        ("recu.pdf", "application/pdf", "pdf", 1234),
    )?;
    piece(db, (1, 1, 1), "3", ("timbre.png", "image/png", "image", 50))?;
    lettre(db, (1, 2, 1), NOA, 200)?;
    piece(
        db,
        (1, 2, 1),
        "2",
        (
            "Plan.ods",
            "application/vnd.oasis.opendocument.spreadsheet",
            "tableur",
            800,
        ),
    )?;
    // Expéditeur en attente au tri, dans la réception puis dans un dossier.
    db.execute_batch(
        "INSERT INTO sender_decisions(account_id,address,state) VALUES
            (1,'attente@recette.test','en_attente'),(1,'refus@recette.test','refuse')",
    )?;
    lettre(db, (1, 1, 11), ("attente@recette.test", None), 300)?;
    piece(
        db,
        (1, 1, 11),
        "2",
        ("secret.pdf", "application/pdf", "pdf", 10),
    )?;
    lettre(db, (1, 2, 2), ("attente@recette.test", None), 300)?;
    piece(
        db,
        (1, 2, 2),
        "2",
        ("rangé.pdf", "application/pdf", "pdf", 10),
    )?;
    // Expéditeur refusé, même arrivé avant le repère du tri.
    lettre(db, (1, 1, 2), ("refus@recette.test", None), 300)?;
    piece(
        db,
        (1, 1, 2),
        "2",
        ("refus.zip", "application/zip", "archive", 10),
    )?;
    // Corbeille, Indésirables et Brouillons.
    for dossier in [4, 5, 6] {
        lettre(db, (1, dossier, 1), CAISSE, 300)?;
        piece(
            db,
            (1, dossier, 1),
            "2",
            ("ailleurs.pdf", "application/pdf", "pdf", 10),
        )?;
    }
    // La boîte de Bob, dont la réception passe au tri dès le premier UID.
    db.execute(
        "INSERT INTO sender_decisions(account_id,address,state) VALUES (2,?1,'accepte')",
        [CAISSE.0],
    )?;
    lettre(db, (2, 3, 1), CAISSE, 300)?;
    piece(
        db,
        (2, 3, 1),
        "2",
        ("bob.pdf", "application/pdf", "pdf", 10),
    )?;
    Ok(())
}

async fn appeler(
    router: &Router,
    requete: &str,
    compte: Option<u8>,
) -> Result<(StatusCode, Value), Error> {
    let mut demande = Request::get(format!("/api/v1/files/attachments{requete}"));
    if let Some(id) = compte {
        demande = demande.header(
            COOKIE,
            format!("__Host-pli_session={}", hex::encode(jeton(id))),
        );
    }
    let reponse = router.clone().oneshot(demande.body(Body::empty())?).await?;
    let statut = reponse.status();
    let corps = to_bytes(reponse.into_body(), usize::MAX).await?;
    Ok((statut, serde_json::from_slice(&corps)?))
}

/// Noms des pièces de la page, et son curseur.
async fn noms(
    router: &Router,
    requete: &str,
    compte: u8,
) -> Result<(Vec<String>, Option<String>), Error> {
    let (statut, corps) = appeler(router, requete, Some(compte)).await?;
    assert_eq!(statut, StatusCode::OK, "{requete} {corps}");
    let noms = corps["pieces"]
        .as_array()
        .expect("pièces")
        .iter()
        .map(|p| p["nom"].as_str().expect("nom").to_owned())
        .collect();
    Ok((noms, corps["curseur_suivant"].as_str().map(str::to_owned)))
}

#[tokio::test]
async fn liste_les_seules_pieces_lisibles_du_compte_avec_leur_lettre_source() -> Result<(), Error> {
    let (app, router) = boites()?;
    garnir(&*app.db.writer()?)?;
    let (statut, corps) = appeler(&router, "", Some(1)).await?;
    assert_eq!(statut, StatusCode::OK, "{corps}");
    assert_eq!(
        corps,
        json!({
            "type": null,
            "expediteur": null,
            "tri": "date",
            "pieces": [
                {"message": "2-1-1", "fil": "fil-2-1", "partie": "2", "nom": "Plan.ods",
                 "mime": "application/vnd.oasis.opendocument.spreadsheet", "type": "tableur",
                 "taille": 800, "date": 200,
                 "expediteur": {"nom": null, "adresse": "noa@recette.test"}},
                {"message": "1-1-1", "fil": "fil-1-1", "partie": "3", "nom": "timbre.png",
                 "mime": "image/png", "type": "image", "taille": 50, "date": 100,
                 "expediteur": {"nom": "Caisse", "adresse": "caisse@recette.test"}},
                {"message": "1-1-1", "fil": "fil-1-1", "partie": "2", "nom": "recu.pdf",
                 "mime": "application/pdf", "type": "pdf", "taille": 1234, "date": 100,
                 "expediteur": {"nom": "Caisse", "adresse": "caisse@recette.test"}}
            ],
            "expediteurs": [
                {"adresse": "caisse@recette.test", "nom": "Caisse", "pieces": 2},
                {"adresse": "noa@recette.test", "nom": null, "pieces": 1}
            ],
            "curseur_suivant": null
        })
    );
    assert_eq!(noms(&router, "", 2).await?.0, ["bob.pdf"]);
    let (statut, _) = appeler(&router, "", None).await?;
    assert_eq!(statut, StatusCode::UNAUTHORIZED);
    Ok(())
}

#[tokio::test]
async fn combine_les_filtres_par_type_et_par_expediteur() -> Result<(), Error> {
    let (app, router) = boites()?;
    garnir(&*app.db.writer()?)?;
    for (requete, attendus) in [
        ("?type=pdf", vec!["recu.pdf"]),
        (
            "?expediteur=%20CAISSE@recette.test",
            vec!["timbre.png", "recu.pdf"],
        ),
        ("?type=pdf&expediteur=caisse@recette.test", vec!["recu.pdf"]),
        ("?type=pdf&expediteur=noa@recette.test", vec![]),
        (
            "?type=tableur&expediteur=noa@recette.test",
            vec!["Plan.ods"],
        ),
        ("?type=video", vec![]),
        (
            "?type=&expediteur=",
            vec!["Plan.ods", "timbre.png", "recu.pdf"],
        ),
    ] {
        assert_eq!(noms(&router, requete, 1).await?.0, attendus, "{requete}");
    }
    let (_, corps) = appeler(&router, "?type=pdf&expediteur=noa@recette.test", Some(1)).await?;
    assert_eq!(
        (&corps["type"], &corps["expediteur"]),
        (&json!("pdf"), &json!("noa@recette.test"))
    );
    // Les expéditeurs proposés suivent la famille choisie, pas l’expéditeur choisi.
    assert_eq!(
        corps["expediteurs"],
        json!([{"adresse": "caisse@recette.test", "nom": "Caisse", "pieces": 1}])
    );
    Ok(())
}

#[tokio::test]
async fn trie_par_date_nom_ou_taille_et_reprend_au_curseur() -> Result<(), Error> {
    let (app, router) = boites()?;
    garnir(&*app.db.writer()?)?;
    for (tri, attendus) in [
        ("date", ["Plan.ods", "timbre.png", "recu.pdf"]),
        ("nom", ["Plan.ods", "recu.pdf", "timbre.png"]),
        ("taille", ["recu.pdf", "Plan.ods", "timbre.png"]),
    ] {
        let mut vus = Vec::new();
        let mut suite = String::new();
        for page in 0..3 {
            let (noms, curseur) = noms(&router, &format!("?tri={tri}&taille=1{suite}"), 1).await?;
            vus.extend(noms);
            assert_eq!(curseur.is_some(), page < 2, "{tri} {page}");
            suite = curseur.map(|c| format!("&curseur={c}")).unwrap_or_default();
        }
        assert_eq!(vus, attendus, "{tri}");
    }
    // Un curseur ne vaut que pour sa galerie et son compte.
    let (_, curseur) = noms(&router, "?tri=nom&taille=1", 1).await?;
    let curseur = curseur.expect("curseur");
    for (requete, compte) in [
        (format!("?tri=date&taille=1&curseur={curseur}"), 1),
        (format!("?tri=nom&type=pdf&taille=1&curseur={curseur}"), 1),
        (format!("?tri=nom&taille=1&curseur={curseur}"), 2),
        ("?curseur=7a7a".to_owned(), 1),
        ("?curseur=pas-hexa".to_owned(), 1),
    ] {
        let (statut, corps) = appeler(&router, &requete, Some(compte)).await?;
        assert_eq!(statut, StatusCode::BAD_REQUEST, "{requete}");
        assert_eq!(corps["code"], "galerie_invalide");
    }
    Ok(())
}

#[tokio::test]
async fn refuse_un_filtre_un_tri_ou_une_taille_invalides() -> Result<(), Error> {
    let (_, router) = boites()?;
    let longue = "a".repeat(320);
    for (requete, attendu) in [
        ("?taille=100".to_owned(), StatusCode::OK),
        ("?taille=101".to_owned(), StatusCode::BAD_REQUEST),
        ("?taille=0".to_owned(), StatusCode::BAD_REQUEST),
        ("?type=inconnu".to_owned(), StatusCode::BAD_REQUEST),
        ("?tri=poids".to_owned(), StatusCode::BAD_REQUEST),
        (format!("?expediteur={longue}"), StatusCode::OK),
        (format!("?expediteur={longue}a"), StatusCode::BAD_REQUEST),
    ] {
        let (statut, corps) = appeler(&router, &requete, Some(1)).await?;
        assert_eq!(statut, attendu, "{requete} {corps}");
    }
    Ok(())
}

#[tokio::test]
async fn une_piece_suit_sa_lettre_deplacee_et_disparait_avec_elle() -> Result<(), Error> {
    let (app, router) = boites()?;
    garnir(&*app.db.writer()?)?;
    let db = app.db.writer()?;
    // Déplacée dans l’Atelier sous un autre UID, la lettre garde ses pièces.
    db.execute(
        "UPDATE messages SET folder_id=2,uid=9 WHERE (account_id,folder_id,uid)=(1,1,1)",
        [],
    )?;
    let cles: Vec<(i64, i64, String)> = db
        .prepare("SELECT folder_id,uid,part FROM message_attachments WHERE name IN ('recu.pdf','timbre.png') ORDER BY part")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<rusqlite::Result<_>>()?;
    assert_eq!(cles, [(2, 9, "2".into()), (2, 9, "3".into())]);
    db.execute(
        "DELETE FROM messages WHERE (account_id,folder_id,uid)=(1,2,9)",
        [],
    )?;
    drop(db);
    assert_eq!(noms(&router, "", 1).await?.0, ["Plan.ods"]);
    Ok(())
}
