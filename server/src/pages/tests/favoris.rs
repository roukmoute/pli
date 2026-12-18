use super::*;

const FAVORIS: &str = "/api/v1/views/favoris";
const ETOILE: &str = r#"["\\Flagged"]"#;

fn ids(page: &Value, section: &str) -> Vec<String> {
    page[section]
        .as_array()
        .unwrap()
        .iter()
        .map(|fil| fil["id"].as_str().unwrap().to_owned())
        .collect()
}

#[tokio::test]
async fn les_favoris_reunissent_les_lettres_etoilees_hors_corbeille_et_indesirables()
-> Result<(), Error> {
    let app = boite()?;
    let router = app.router();
    {
        let db = app.db.writer()?;
        db.execute_batch(
            "INSERT INTO folders(id,account_id,remote_path,role,uidvalidity,uidnext) VALUES
                 (5,1,'Papierkorb','trash',1,1),(6,1,'Spam','junk',1,1);
             UPDATE inbox_markers SET uidnext=9 WHERE account_id=2;",
        )?;
        let etoile = json!(["\\Flagged"]);
        // Réception : une lettre étoilée et sa réponse sans étoile, puis un fil sans étoile.
        lettre(&db, 1, 1, "fil-a", "noa@recette.test", etoile.clone())?;
        lettre(&db, 1, 2, "fil-a", "noa@recette.test", json!([]))?;
        lettre(&db, 1, 3, "fil-c", "noa@recette.test", json!([]))?;
        // Dossier personnel : étoile déjà lue, écrite autrement par la messagerie.
        lettre(
            &db,
            2,
            1,
            "fil-b",
            "noa@recette.test",
            json!(["\\Seen", "\\FLAGGED"]),
        )?;
        // Corbeille, Indésirables, lettre en attente de tri et boîte de Bob : hors des Favoris.
        lettre(&db, 5, 1, "fil-d", "noa@recette.test", etoile.clone())?;
        lettre(&db, 6, 1, "fil-e", "noa@recette.test", etoile.clone())?;
        lettre(&db, 1, 12, "fil-f", "inconnue@recette.test", etoile.clone())?;
        lettre(&db, 3, 1, "fil-g", "noa@recette.test", etoile)?;
    }
    let page = lire(&router, FAVORIS).await?;
    assert_eq!(page["vue"], "favoris");
    assert_eq!(page["total"], 2);
    assert_eq!(ids(&page, "nouveaux"), ["fil-a"]);
    assert_eq!(ids(&page, "deja_vus"), ["fil-b"]);
    // Seule la lettre étoilée du fil compte dans cette vue.
    assert_eq!(page["nouveaux"][0]["nombre_messages"], 1);
    assert_eq!(page["nouveaux"][0]["etoile"], true);
    let (_, bob) = reponse(&router, FAVORIS, Some(2)).await?;
    assert_eq!(ids(&bob, "nouveaux"), ["fil-g"]);

    // Une étoile posée ou retirée fait entrer ou sortir le fil.
    {
        let db = app.db.writer()?;
        db.execute(
            "UPDATE messages SET flags=?1 WHERE (folder_id,uid)=(1,3)",
            [ETOILE],
        )?;
        db.execute(
            "UPDATE messages SET flags='[]' WHERE (folder_id,uid)=(1,1)",
            [],
        )?;
    }
    let page = lire(&router, FAVORIS).await?;
    assert_eq!(page["total"], 2);
    assert_eq!(ids(&page, "nouveaux"), ["fil-c"]);
    // Jetée à la corbeille, une lettre étoilée quitte les Favoris.
    app.db.writer()?.execute(
        "UPDATE messages SET folder_id=5,uid=9 WHERE (folder_id,uid)=(2,1)",
        [],
    )?;
    let page = lire(&router, FAVORIS).await?;
    assert_eq!(page["total"], 1);
    assert!(ids(&page, "deja_vus").is_empty());

    // Une vue inconnue n’existe pour personne : elle se refuse avant même la session.
    for inconnue in ["/api/v1/views/favori", "/api/v1/views/tri"] {
        assert_eq!(
            reponse(&router, inconnue, None).await?.0,
            StatusCode::NOT_FOUND
        );
    }
    Ok(())
}
