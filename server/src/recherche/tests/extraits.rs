use super::*;

#[tokio::test]
async fn le_passage_d_une_lettre_reste_identique_a_celui_de_la_recherche_locale()
-> Result<(), Error> {
    let (app, router) = boites()?;
    {
        let db = app.db.writer()?;
        lettre_avec_extrait(&db, 2, "visite", "Bonjour")?;
        db.execute(
            "INSERT INTO message_bodies(account_id,folder_id,uidvalidity,uid,render_version,content)
             VALUES(1,1,1,2,?1,?2)",
            params![crate::lecture::VERSION_DU_RENDU, r#"{"html":"<p>Corps</p>","images":[],"pieces":[]}"#],
        )?;
        texte(
            &db,
            1,
            2,
            &format!("{}Visite du Château de la vallée.", "Début ".repeat(80)),
        )?;
    }
    let criteres = "perimetre=reception&texte=chateau&sans=ferme";
    let url = format!("/api/v1/messages/1-1-2/snippet?{criteres}");
    let (statut, extrait) = appeler(&router, &url, Some(1)).await?;
    assert_eq!(statut, StatusCode::OK);
    assert!(
        extrait
            .as_str()
            .unwrap()
            .contains("du Château de la vallée")
    );
    let local = chercher(&router, "", criteres).await?;
    assert_eq!(extrait, local["resultats"][0]["extrait"]);
    assert_eq!(local["resultats"][0]["non_lu"], true);
    assert_eq!(
        appeler(&router, &url, Some(2)).await?.0,
        StatusCode::NOT_FOUND
    );
    let autre = url.replace("chateau", "jardin");
    assert_eq!(appeler(&router, &autre, Some(1)).await?.1, Value::Null);
    Ok(())
}

#[tokio::test]
async fn le_passage_valide_la_recherche_et_respecte_la_limite_du_prechargement() -> Result<(), Error>
{
    let (app, router) = boites()?;
    let chemin = "/api/v1/messages/1-1-2/snippet?perimetre=reception";
    let url = format!("{chemin}&requete=chateau");
    assert_eq!(
        appeler(&router, chemin, Some(1)).await?.0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        appeler(&router, &url.replace("1-1-2", "invalide"), Some(1))
            .await?
            .0,
        StatusCode::NOT_FOUND
    );
    lettre_avec_extrait(&*app.db.writer()?, 2, "visite", "Bonjour")?;
    app.db
        .writer()?
        .execute("UPDATE messages SET size=262144 WHERE uid=2", [])?;
    // Sans accès à la messagerie la liste conserve l’extrait initial.
    assert_eq!(
        appeler(&router, &url, Some(1)).await?,
        (StatusCode::OK, Value::Null)
    );
    app.db
        .writer()?
        .execute("UPDATE messages SET size=262145 WHERE uid=2", [])?;
    assert_eq!(
        appeler(&router, &url, Some(1)).await?.0,
        StatusCode::PAYLOAD_TOO_LARGE
    );
    Ok(())
}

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

#[tokio::test]
async fn montre_le_passage_et_combine_expression_inclusion_et_exclusion() -> Result<(), Error> {
    let (app, router) = boites()?;
    {
        let db = app.db.writer()?;
        for (uid, fil, corps) in [
            (1, "ensemble", "Ce chargeur de vélo est bleu."),
            (2, "autre", "Le chargeur bleu de ce vélo."),
            (3, "rouge", "Le chargeur de vélo rouge."),
            (4, "archive", "Ce chargeur de vélo bleu est vendu."),
            (5, "occasion", "Un chargeur de vélo bleu d’occasion."),
        ] {
            lettre_avec_extrait(&db, uid, fil, "Bonjour")?;
            texte(
                &db,
                1,
                uid,
                &format!("{} {corps} {}", "début ".repeat(80), "fin ".repeat(80)),
            )?;
        }
    }
    let p = "perimetre=reception&expression=chargeur%20de%20velo";
    let phrase = chercher(&router, "", p).await?;
    assert_eq!(fils(&phrase), ["occasion", "archive", "rouge", "ensemble"]);
    let affine = chercher(
        &router,
        "commande",
        &format!("{p}&aussi=bleu&sans=vendu%20occasion"),
    )
    .await?;
    assert_eq!(fils(&affine), ["ensemble"]);
    assert_eq!(affine["filtres"]["expression"], "chargeur de velo");
    assert_eq!(affine["filtres"]["sans"], "vendu occasion");
    assert_eq!(affine["filtres"]["aussi"], "bleu");
    let extrait = affine["resultats"][0]["extrait"].as_str().unwrap();
    assert!(extrait.contains("chargeur de vélo"));
    assert!(extrait.starts_with('…') && extrait.ends_with('…'));
    let (statut, _) = appeler(
        &router,
        "/api/v1/search?perimetre=reception&sans=bleu",
        Some(1),
    )
    .await?;
    assert_eq!(statut, StatusCode::BAD_REQUEST);
    Ok(())
}
