use super::*;

/// Alice : une lettre admise en Réception, une au Flux, une dans l’Atelier, une jetée
/// à la Corbeille, toutes sur une facture. La première est étoilée et mise de côté.
fn courrier(app: &TestApp) -> Result<(), Error> {
    let db = app.db.writer()?;
    db.execute_batch(
        "INSERT INTO folders(id,account_id,remote_path,role,uidvalidity,uidnext) VALUES
             (4,1,'Papierkorb','trash',1,9);
         INSERT INTO sender_decisions(account_id,address,state,destination) VALUES
             (1,'journal@recette.test','accepte','flux');",
    )?;
    lettre(
        &db,
        1,
        1,
        "fil-reception",
        "noa@recette.test",
        "Facture de mars",
    )?;
    lettre(
        &db,
        1,
        10,
        "fil-flux",
        "journal@recette.test",
        "Facture du journal",
    )?;
    lettre(
        &db,
        2,
        1,
        "fil-atelier",
        "noa@recette.test",
        "Facture de l’atelier",
    )?;
    lettre(
        &db,
        4,
        1,
        "fil-corbeille",
        "noa@recette.test",
        "Facture jetée",
    )?;
    db.execute_batch(
        "UPDATE messages SET flags='[\"\\\\Flagged\"]' WHERE folder_id IN (1,4) AND uid=1;
         INSERT INTO thread_marks VALUES (1,'fil-reception','de_cote');",
    )?;
    Ok(())
}

#[tokio::test]
async fn cherche_dans_la_vue_ou_le_dossier_demande() -> Result<(), Error> {
    let (app, router) = boites()?;
    courrier(&app)?;
    for (perimetre, attendus) in [
        ("reception", vec!["fil-reception"]),
        ("flux", vec!["fil-flux"]),
        ("justificatifs", vec![]),
        ("favoris", vec!["fil-reception"]),
        ("de_cote", vec!["fil-reception"]),
        ("repondre_plus_tard", vec![]),
        ("dossier/1", vec!["fil-flux", "fil-reception"]),
        ("dossier/2", vec!["fil-atelier"]),
        ("dossier/4", vec!["fil-corbeille"]),
    ] {
        let trouves = chercher(&router, "facture", &format!("perimetre={perimetre}")).await?;
        assert_eq!(fils(&trouves), attendus, "{perimetre}");
        assert_eq!(trouves["perimetre"], perimetre);
    }
    Ok(())
}

#[tokio::test]
async fn annonce_la_couverture_de_l_index() -> Result<(), Error> {
    let (app, router) = boites()?;
    courrier(&app)?;
    let couverture = |recherche: Value| recherche["couverture"].clone();
    // Sans avancement connu, l’import de la Réception reste à faire.
    let debut = chercher(&router, "facture", "perimetre=reception").await?;
    assert_eq!(
        couverture(debut),
        json!({"import_en_cours": true, "lettres": 1, "textes": 0})
    );
    {
        let db = app.db.writer()?;
        // Un expéditeur refusé après coup laisse en cache le rendu de sa lettre déjà lue.
        lettre(
            &db,
            1,
            11,
            "fil-refus",
            "spam@recette.test",
            "Facture refusée",
        )?;
        db.execute_batch(
            "INSERT INTO folder_imports VALUES (1,1,10,5,3),(2,1,2,1,1);
             INSERT INTO message_bodies VALUES (1,1,1,10,0,'{}');
             INSERT INTO sender_decisions(account_id,address,state)
                 VALUES (1,'spam@recette.test','refuse');",
        )?;
        db.execute(
            "INSERT INTO message_bodies VALUES (1,1,1,1,?1,'{}'),(1,4,1,1,?1,'{}'),(1,1,1,11,?1,'{}')",
            [crate::lecture::VERSION_DU_RENDU],
        )?;
    }
    // Seul un rendu à jour compte : celui de la lettre du Flux date d’une ancienne version.
    // La lettre refusée reste hors du compte de la Réception.
    for (perimetre, attendue) in [
        (
            "reception",
            json!({"import_en_cours": true, "lettres": 1, "textes": 1}),
        ),
        (
            "flux",
            json!({"import_en_cours": true, "lettres": 1, "textes": 0}),
        ),
        (
            "dossier/2",
            json!({"import_en_cours": false, "lettres": 1, "textes": 0}),
        ),
        (
            "dossier/4",
            json!({"import_en_cours": true, "lettres": 1, "textes": 1}),
        ),
    ] {
        let trouves = chercher(&router, "facture", &format!("perimetre={perimetre}")).await?;
        assert_eq!(couverture(trouves), attendue, "{perimetre}");
    }
    // Un dossier vide n’attend aucun import.
    app.db
        .writer()?
        .execute("UPDATE folders SET uidnext=1 WHERE id=4", [])?;
    let vide = chercher(&router, "facture", "perimetre=dossier/4").await?;
    assert_eq!(couverture(vide)["import_en_cours"], false);
    app.db
        .writer()?
        .execute("UPDATE folder_imports SET indexed=5 WHERE folder_id=1", [])?;
    let fini = chercher(&router, "facture", "perimetre=reception").await?;
    assert_eq!(couverture(fini)["import_en_cours"], false);
    Ok(())
}
