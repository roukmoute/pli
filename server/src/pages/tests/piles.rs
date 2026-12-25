use super::*;

#[tokio::test]
async fn la_reception_compte_les_fils_de_chaque_pile_et_chaque_compte_lit_les_siens()
-> Result<(), Error> {
    let app = boite()?;
    {
        let db = app.db.writer()?;
        db.execute("UPDATE inbox_markers SET uidnext=10 WHERE account_id=2", [])?;
        for (compte, dossier, uid, fil, marque) in [
            (1, 1, 1, "atelier", "repondre_plus_tard"),
            (1, 1, 2, "inscription", "repondre_plus_tard"),
            (1, 1, 3, "facture", "de_cote"),
            (2, 3, 1, "prive", "de_cote"),
        ] {
            lettre(&db, dossier, uid, fil, "recette@exemple.test", json!([]))?;
            db.execute(
                "INSERT INTO thread_marks(account_id,thread_id,mark) VALUES(?1,?2,?3)",
                params![compte, fil, marque],
            )?;
        }
        lettre(&db, 1, 4, "atelier", "recette@exemple.test", json!([]))?;
        db.execute(
            "UPDATE messages SET received_at=110 WHERE folder_id=1 AND uid=4",
            [],
        )?;
    }
    let route = app.router();
    let page = lire(&route, RECEPTION).await?;
    assert_eq!(page["piles"], json!({"repondre_plus_tard":2,"de_cote":1}));
    assert_eq!(page["total"], 1);
    assert_eq!(page["compteurs"]["reception"], 1);
    assert_eq!(page["nouveaux"][0]["id"], "facture");
    assert_eq!(page["reponses"]["total"], 2);
    assert_eq!(page["reponses"]["fils"][0]["id"], "atelier");
    assert_eq!(page["reponses"]["fils"][1]["id"], "inscription");
    for carte in page["reponses"]["fils"].as_array().unwrap() {
        assert!(carte.get("extrait").is_none());
    }
    let attente = lire(&route, "/api/v1/views/repondre_plus_tard").await?;
    assert_eq!(attente["total"], 2);
    assert_eq!(attente["nouveaux"][0]["id"], "atelier");
    assert_eq!(attente["nouveaux"][0]["nombre_messages"], 2);
    assert_eq!(attente["nouveaux"][1]["id"], "inscription");
    assert!(attente.get("piles").is_none());
    assert!(attente.get("reponses").is_none());
    assert!(
        lire(&route, "/api/v1/views/flux")
            .await?
            .get("piles")
            .is_none()
    );
    let autre = reponse(&route, RECEPTION, Some(2)).await?;
    assert_eq!(
        autre.1["piles"],
        json!({"repondre_plus_tard":0,"de_cote":1})
    );
    assert!(autre.1.get("reponses").is_none());
    let cote = reponse(&route, "/api/v1/views/de_cote", Some(2)).await?;
    assert_eq!(cote.1["total"], 1);
    assert_eq!(cote.1["nouveaux"][0]["id"], "prive");
    Ok(())
}

#[test]
fn la_migration_retire_les_fils_deja_en_pile_de_la_seule_reception() -> Result<(), Error> {
    let mut db = Connection::open_in_memory()?;
    crate::db::migrer_jusqu_a(&mut db, 60)?;
    db.execute_batch(BOITES_DE_TEST)?;
    lettre(
        &db,
        1,
        1,
        "atelier",
        "lea@recette.test",
        json!(["\\Flagged"]),
    )?;
    lettre(&db, 1, 2, "plan", "lea@recette.test", json!([]))?;
    db.execute_batch(
        "INSERT INTO thread_marks VALUES (1,'atelier','repondre_plus_tard'),(1,'plan','de_cote');",
    )?;
    let compte = |db: &Connection, vue: &str| {
        db.query_row(
            "SELECT count(*) FROM list_threads WHERE account_id=1 AND scope=?1",
            [vue],
            |row| row.get::<_, i64>(0),
        )
    };
    assert_eq!(compte(&db, "reception")?, 2);
    crate::db::migrer_jusqu_a(&mut db, 61)?;
    assert_eq!(compte(&db, "reception")?, 1);
    assert_eq!(compte(&db, "dossier/1")?, 2);
    assert_eq!(compte(&db, "favoris")?, 1);
    assert_eq!(compte(&db, "repondre_plus_tard")?, 1);
    assert_eq!(compte(&db, "de_cote")?, 1);
    db.execute(
        "UPDATE thread_marks SET mark='de_cote' WHERE thread_id='atelier'",
        [],
    )?;
    assert_eq!(compte(&db, "reception")?, 2);
    Ok(())
}
