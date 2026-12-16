use super::*;

/// Lettre jamais ouverte de l’INBOX d’Alice, dont la messagerie n’a donné que l’extrait.
fn lettre_avec_extrait(
    db: &Connection,
    uid: i64,
    fil: &str,
    extrait: &str,
) -> rusqlite::Result<usize> {
    db.execute(
        "INSERT INTO messages(account_id,folder_id,uidvalidity,uid,thread_id,sender_address,
         sender_name,subject,received_at,recipients,flags,size,has_attachments,snippet)
         VALUES(1,1,1,?1,?2,'atelier@recette.test','Atelier','Commande',?1*100,'{}','[]',15,0,?3)",
        params![uid, fil, extrait],
    )
}

#[tokio::test]
async fn trouve_une_lettre_jamais_ouverte_par_les_mots_de_son_extrait() -> Result<(), Error> {
    let (app, router) = boites()?;
    lettre_avec_extrait(
        &*app.db.writer()?,
        2,
        "commande",
        "Nous vous remercions pour votre retour",
    )?;
    let trouves = chercher(&router, "remercions", "perimetre=reception").await?;
    assert_eq!(fils(&trouves), ["commande"]);
    // Le texte n’est pas indexé pour autant : la couverture le dit toujours.
    assert_eq!(trouves["couverture"]["textes"], 0);
    Ok(())
}

#[tokio::test]
async fn un_rendu_retire_du_cache_rend_a_l_index_l_extrait_de_sa_lettre() -> Result<(), Error> {
    let (app, router) = boites()?;
    {
        let db = app.db.writer()?;
        lettre_avec_extrait(&db, 2, "commande", "Nous vous remercions pour votre retour")?;
        db.execute(
            "INSERT INTO message_bodies(account_id,folder_id,uidvalidity,uid,render_version,content)
             VALUES(1,1,1,2,1,'{}')",
            [],
        )?;
        texte(&db, 1, 2, "Le colis part demain")?;
    }
    assert_eq!(
        fils(&chercher(&router, "colis", "perimetre=reception").await?),
        ["commande"]
    );
    assert!(fils(&chercher(&router, "remercions", "perimetre=reception").await?).is_empty());
    app.db
        .writer()?
        .execute("DELETE FROM message_bodies WHERE uid=2", [])?;
    assert_eq!(
        fils(&chercher(&router, "remercions", "perimetre=reception").await?),
        ["commande"]
    );
    assert!(fils(&chercher(&router, "colis", "perimetre=reception").await?).is_empty());
    Ok(())
}

#[test]
fn la_migration_verse_l_extrait_des_lettres_deja_connues_dans_l_index() -> Result<(), Error> {
    let mut db = Connection::open_in_memory()?;
    crate::db::migrer_jusqu_a(&mut db, 48)?;
    db.execute_batch(crate::test_support::BOITES_DE_TEST)?;
    lettre_avec_extrait(&db, 2, "commande", "Nous vous remercions pour votre retour")?;
    let trouvees = |db: &Connection| -> rusqlite::Result<i64> {
        db.query_row(
            "SELECT count(*) FROM message_search WHERE message_search MATCH 'remercions'",
            [],
            |ligne| ligne.get(0),
        )
    };
    assert_eq!(trouvees(&db)?, 0);
    crate::db::migrer_jusqu_a(&mut db, 49)?;
    assert_eq!(trouvees(&db)?, 1);
    Ok(())
}
