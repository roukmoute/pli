use super::*;
use crate::recherche::{Filtres, expression};

/// Dossiers d’Alice : Projets et ses sous-dossiers, un voisin dont le nom commence
/// pareil sans être un sous-dossier, et un dossier à part. Bob a aussi son Projets.
const ARBRE: &str =
    "INSERT INTO folders(id,account_id,remote_path,delimiter,role,uidvalidity,uidnext)
    VALUES (10,1,'Projets','/',NULL,1,50),(11,1,'Projets/2026','/',NULL,1,50),
           (12,1,'Projets/2026/Mars','/',NULL,1,50),(13,1,'Projets anciens','/',NULL,1,50),
           (14,1,'Divers','/',NULL,1,50),(15,2,'Projets','/',NULL,1,50);";

/// Lettre de Noa reçue à `date`, adressée à `destinataire`. `pieces` donne les noms de ses
/// pièces ; sans valeur, elle n’en a pas.
fn envoi(
    db: &Connection,
    (dossier, uid): (i64, i64),
    fil: &str,
    destinataire: &str,
    date: i64,
    pieces: Option<&str>,
) -> rusqlite::Result<usize> {
    db.execute(
        "INSERT INTO messages(account_id,folder_id,uidvalidity,uid,thread_id,sender_address,
         sender_name,subject,received_at,recipients,flags,size,has_attachments,snippet,
         attachment_names)
         VALUES((SELECT account_id FROM folders WHERE id=?1),?1,1,?2,?3,'noa@recette.test','Noa',
                'Rapport '||?3,?5,json_object('to',json_array(json_object('address',?4)),
                'cc',json_array(),'bcc',json_array()),'[]',15,?6 IS NOT NULL,'',?6)",
        params![dossier, uid, fil, destinataire, date, pieces],
    )
}

const LEA: &str = "lea@recette.test";

/// Projets et ses sous-dossiers, le voisin, Divers et le Projets de Bob, garnis.
fn garnir(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch(ARBRE)?;
    for (lettre, fil, destinataire, date, pieces) in [
        ((10, 1), "fil-projets", LEA, 900, Some("devis.pdf")),
        (
            (10, 2),
            "fil-bob",
            "bob@recette.test",
            1200,
            Some("devis.pdf"),
        ),
        ((11, 1), "fil-2026", LEA, 1500, Some("plan.png")),
        ((11, 2), "fil-tot", LEA, 899, Some("plan.png")),
        ((11, 3), "fil-tard", LEA, 2000, Some("plan.png")),
        ((12, 1), "fil-mars", LEA, 1800, Some("")),
        ((12, 2), "fil-sans-piece", LEA, 1700, None),
        ((13, 1), "fil-voisin", LEA, 1300, Some("devis.pdf")),
        ((14, 1), "fil-divers", LEA, 1400, Some("devis.pdf")),
        ((15, 1), "fil-de-bob", LEA, 1600, Some("devis.pdf")),
    ] {
        envoi(db, lettre, fil, destinataire, date, pieces)?;
    }
    Ok(())
}

/// Recherche d’Alice par les seuls filtres, sans saisie libre.
async fn filtrer(router: &Router, suite: &str) -> Result<Value, Error> {
    let (statut, corps) = appeler(router, &format!("/api/v1/search?{suite}"), Some(1)).await?;
    assert_eq!(statut, StatusCode::OK, "{suite} {corps}");
    Ok(corps)
}

#[test]
fn chaque_champ_du_panneau_interroge_sa_colonne() {
    let tous = Filtres {
        expediteur: Some("Noa".into()),
        destinataire: Some("léa r".into()),
        objet: Some("devis".into()),
        texte: Some("tondeuse".into()),
        piece: Some("plan.pdf".into()),
        ..Filtres::default()
    };
    assert_eq!(
        expression(3, "", &tous).as_deref(),
        Some(concat!(
            "account:\"3\" AND sender:(\"Noa\"*) AND recipients:(\"léa\"* \"r\") ",
            "AND subject:(\"devis\"*) AND body:(\"tondeuse\"*) AND attachments:(\"plan.pdf\"*)"
        ))
    );
    let objet = Filtres {
        objet: Some("mars".into()),
        ..Filtres::default()
    };
    assert_eq!(
        expression(3, "facture", &objet).as_deref(),
        Some(concat!(
            "account:\"3\" AND {subject sender recipients body attachments}:(\"facture\"*) ",
            "AND subject:(\"mars\"*)"
        ))
    );
    // Dates et pièces ne cherchent aucun mot : seules, elles ne font pas une recherche.
    let sans_mot = Filtres {
        pieces: true,
        depuis: Some(1),
        avant: Some(2),
        ..Filtres::default()
    };
    assert_eq!(expression(3, "", &sans_mot), None);
}

#[tokio::test]
async fn refuse_un_critere_invalide() -> Result<(), Error> {
    let (app, router) = boites()?;
    garnir(&*app.db.writer()?)?;
    let long = "d".repeat(256);
    let dernier_jour = 253_402_300_799_i64;
    for (suite, attendu) in [
        (
            format!("destinataire={long}&perimetre=tout"),
            StatusCode::OK,
        ),
        (
            format!("destinataire={long}d&perimetre=tout"),
            StatusCode::BAD_REQUEST,
        ),
        (
            "expediteur=!!&perimetre=tout".into(),
            StatusCode::BAD_REQUEST,
        ),
        (
            "objet=%20&texte=jardin&perimetre=tout".into(),
            StatusCode::OK,
        ),
        (
            "pieces=1&depuis=1&perimetre=tout".into(),
            StatusCode::BAD_REQUEST,
        ),
        ("piece=devis&depuis=0&perimetre=tout".into(), StatusCode::OK),
        (
            "piece=devis&depuis=-1&perimetre=tout".into(),
            StatusCode::BAD_REQUEST,
        ),
        (
            format!("piece=devis&avant={dernier_jour}&perimetre=tout"),
            StatusCode::OK,
        ),
        (
            format!("piece=devis&avant={}&perimetre=tout", dernier_jour + 1),
            StatusCode::BAD_REQUEST,
        ),
        (
            "piece=devis&depuis=5&avant=6&perimetre=tout".into(),
            StatusCode::OK,
        ),
        (
            "piece=devis&depuis=6&avant=6&perimetre=tout".into(),
            StatusCode::BAD_REQUEST,
        ),
        (
            "piece=devis&depuis=7&avant=6&perimetre=tout".into(),
            StatusCode::BAD_REQUEST,
        ),
        (
            "piece=devis&sous_dossiers=1&perimetre=dossier/10".into(),
            StatusCode::OK,
        ),
        (
            "piece=devis&sous_dossiers=1&perimetre=tout".into(),
            StatusCode::BAD_REQUEST,
        ),
        (
            "piece=devis&sous_dossiers=1&perimetre=reception".into(),
            StatusCode::BAD_REQUEST,
        ),
        (
            "piece=devis&sous_dossiers=1&perimetre=dossier/15".into(),
            StatusCode::NOT_FOUND,
        ),
        ("piece=devis&perimetre=tous".into(), StatusCode::BAD_REQUEST),
    ] {
        let (statut, corps) = appeler(&router, &format!("/api/v1/search?{suite}"), Some(1)).await?;
        assert_eq!(statut, attendu, "{suite} {corps}");
        if attendu == StatusCode::BAD_REQUEST {
            assert_eq!(corps["code"], "recherche_invalide", "{suite}");
        }
    }
    Ok(())
}

#[tokio::test]
async fn combine_dates_destinataire_piece_et_dossier_etendu() -> Result<(), Error> {
    let (app, router) = boites()?;
    garnir(&*app.db.writer()?)?;
    let criteres = "destinataire=lea&pieces=1&depuis=900&avant=2000";
    let arbre = filtrer(
        &router,
        &format!("{criteres}&perimetre=dossier/10&sous_dossiers=1"),
    )
    .await?;
    assert_eq!(fils(&arbre), ["fil-mars", "fil-2026", "fil-projets"]);
    assert_eq!(arbre["sous_dossiers"], true);
    assert_eq!(
        arbre["filtres"],
        json!({
            "expediteur": null, "destinataire": "lea", "objet": null, "texte": null,
            "piece": null, "pieces": true, "depuis": 900, "avant": 2000
        })
    );
    let dossiers = arbre["resultats"]
        .as_array()
        .expect("résultats")
        .iter()
        .map(|r| r["dossier"].clone())
        .collect::<Vec<_>>();
    assert_eq!(dossiers, [json!(12), json!(11), json!(10)]);
    let seul = filtrer(&router, &format!("{criteres}&perimetre=dossier/10")).await?;
    assert_eq!(fils(&seul), ["fil-projets"]);
    assert_eq!(seul["sous_dossiers"], false);
    let tout = filtrer(&router, &format!("{criteres}&perimetre=tout")).await?;
    assert_eq!(
        fils(&tout),
        [
            "fil-mars",
            "fil-2026",
            "fil-divers",
            "fil-voisin",
            "fil-projets"
        ]
    );
    // Chaque critère retire ses lettres : sans lui, elles reviennent.
    let sans_piece = filtrer(
        &router,
        "destinataire=lea&depuis=900&avant=2000&perimetre=tout",
    )
    .await?;
    assert!(fils(&sans_piece).contains(&"fil-sans-piece"));
    let sans_dates = filtrer(&router, "destinataire=lea&pieces=1&perimetre=tout").await?;
    assert_eq!(fils(&sans_dates)[0], "fil-tard");
    assert!(fils(&sans_dates).contains(&"fil-tot"));
    let sans_destinataire = filtrer(&router, "piece=devis&perimetre=dossier/10").await?;
    assert_eq!(fils(&sans_destinataire), ["fil-bob", "fil-projets"]);
    // L’expéditeur ne se cherche pas parmi les destinataires, ni l’inverse.
    let expediteur = filtrer(&router, "expediteur=lea&perimetre=tout").await?;
    assert!(fils(&expediteur).is_empty());
    let noa = filtrer(&router, "expediteur=noa&objet=mars&perimetre=tout").await?;
    assert_eq!(fils(&noa), ["fil-mars"]);
    let nom = filtrer(&router, "piece=plan&perimetre=tout").await?;
    assert_eq!(fils(&nom), ["fil-tard", "fil-2026", "fil-tot"]);
    // La saisie libre trouve aussi les noms des pièces.
    let libre = chercher(&router, "plan", "perimetre=dossier/11").await?;
    assert_eq!(fils(&libre), ["fil-tard", "fil-2026", "fil-tot"]);
    Ok(())
}

#[tokio::test]
async fn annonce_la_couverture_d_un_arbre_ou_de_tous_les_dossiers() -> Result<(), Error> {
    let (app, router) = boites()?;
    {
        let db = app.db.writer()?;
        garnir(&db)?;
        db.execute(
            "INSERT INTO message_bodies VALUES(1,11,1,1,?1,'{}')",
            [crate::lecture::VERSION_DU_RENDU],
        )?;
        db.execute("INSERT INTO message_bodies VALUES(1,14,1,1,0,'{}')", [])?;
        db.execute_batch(
            "INSERT INTO folder_imports(folder_id,uidvalidity,until_uid,expected,indexed)
             VALUES (10,1,50,2,2),(11,1,50,3,3),(12,1,50,2,2);",
        )?;
    }
    let couverture = |recherche: Value| recherche["couverture"].clone();
    for (perimetre, attendue) in [
        (
            "dossier/10&sous_dossiers=1",
            json!({"import_en_cours": false, "lettres": 7, "textes": 1}),
        ),
        (
            "dossier/10",
            json!({"import_en_cours": false, "lettres": 2, "textes": 0}),
        ),
        (
            "dossier/13",
            json!({"import_en_cours": true, "lettres": 1, "textes": 0}),
        ),
        (
            "tout",
            json!({"import_en_cours": true, "lettres": 9, "textes": 1}),
        ),
    ] {
        let trouves = filtrer(&router, &format!("piece=devis&perimetre={perimetre}")).await?;
        assert_eq!(couverture(trouves), attendue, "{perimetre}");
    }
    Ok(())
}

#[tokio::test]
async fn un_curseur_ne_sert_qu_aux_memes_criteres() -> Result<(), Error> {
    let (app, router) = boites()?;
    garnir(&*app.db.writer()?)?;
    let criteres = "destinataire=lea&pieces=1&perimetre=dossier/10&sous_dossiers=1&taille=2";
    let premiere = filtrer(&router, criteres).await?;
    assert_eq!(fils(&premiere), ["fil-tard", "fil-mars"]);
    let curseur = premiere["curseur_suivant"].as_str().expect("page suivante");
    let seconde = filtrer(&router, &format!("{criteres}&curseur={curseur}")).await?;
    assert_eq!(fils(&seconde), ["fil-2026", "fil-projets"]);
    for autre in [
        "destinataire=lea&pieces=1&perimetre=dossier/10&taille=2",
        "destinataire=lea&perimetre=dossier/10&sous_dossiers=1&taille=2",
        "destinataire=lea&pieces=1&depuis=1&perimetre=dossier/10&sous_dossiers=1&taille=2",
        "destinataire=lea&pieces=1&en_ligne=1&perimetre=dossier/10&sous_dossiers=1&taille=2",
        "destinataire=noa&pieces=1&perimetre=dossier/10&sous_dossiers=1&taille=2",
    ] {
        let (statut, _) = appeler(
            &router,
            &format!("/api/v1/search?{autre}&curseur={curseur}"),
            Some(1),
        )
        .await?;
        assert_eq!(statut, StatusCode::BAD_REQUEST, "{autre}");
    }
    Ok(())
}
