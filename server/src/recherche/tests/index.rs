use include_dir::{Dir, include_dir};
use rusqlite_migration::Migrations;

use super::*;

static MIGRATIONS: Dir<'_> = include_dir!("$CARGO_MANIFEST_DIR/migrations");

fn lignes_indexees(db: &Connection) -> rusqlite::Result<i64> {
    db.query_row("SELECT count(*) FROM message_search", [], |r| r.get(0))
}

#[tokio::test]
async fn l_index_suit_chaque_lettre_de_son_arrivee_a_son_retrait() -> Result<(), Error> {
    let (app, router) = boites()?;
    {
        let db = app.db.writer()?;
        lettre(&db, 1, 1, "fil-a", "noa@recette.test", "Devis du jardin")?;
        lettre(&db, 1, 2, "fil-b", "noa@recette.test", "Devis du garage")?;
        lettre(&db, 2, 1, "fil-c", "noa@recette.test", "Devis de l’atelier")?;
        texte(&db, 1, 1, "Tondeuse comprise.")?;
        assert_eq!(lignes_indexees(&db)?, 3);
    }
    let devis = |suite: &'static str| chercher(&router, "devis", suite);
    assert_eq!(
        fils(&devis("perimetre=reception").await?),
        ["fil-b", "fil-a"]
    );
    {
        let db = app.db.writer()?;
        // Un nouvel objet remplace l’ancien sans toucher au texte.
        db.execute(
            "UPDATE messages SET subject='Facture du garage' WHERE folder_id=1 AND uid=2",
            [],
        )?;
        // Déplacée vers l’Atelier, la lettre garde sa ligne et son texte.
        db.execute(
            "UPDATE messages SET folder_id=2,uid=5 WHERE folder_id=1 AND uid=1",
            [],
        )?;
    }
    assert!(fils(&devis("perimetre=reception").await?).is_empty());
    let garage = chercher(&router, "garage facture", "perimetre=reception").await?;
    assert_eq!(fils(&garage), ["fil-b"]);
    let atelier = chercher(&router, "tondeuse", "perimetre=dossier/2").await?;
    assert_eq!(atelier["resultats"][0]["message"], "2-1-5");
    {
        let db = app.db.writer()?;
        // Le rendu retiré du cache emporte le texte indexé.
        db.execute(
            "INSERT INTO message_bodies VALUES (1,2,1,5,?1,'{}')",
            [crate::lecture::VERSION_DU_RENDU],
        )?;
        db.execute("DELETE FROM message_bodies WHERE folder_id=2 AND uid=5", [])?;
        assert_eq!(lignes_indexees(&db)?, 3);
    }
    assert!(fils(&chercher(&router, "tondeuse", "perimetre=dossier/2").await?).is_empty());
    {
        let db = app.db.writer()?;
        db.execute("DELETE FROM messages WHERE folder_id=1 AND uid=2", [])?;
        assert_eq!(lignes_indexees(&db)?, 2);
        // Le dossier supprimé emporte ses lettres et leurs lignes.
        db.execute("DELETE FROM folders WHERE id=2", [])?;
        assert_eq!(lignes_indexees(&db)?, 0);
    }
    Ok(())
}

#[test]
fn la_migration_indexe_les_lettres_deja_connues() -> Result<(), Error> {
    let dossier = tempfile::tempdir()?;
    let mut db = Connection::open(dossier.path().join("webmail.db"))?;
    let migrations = Migrations::from_directory(&MIGRATIONS)?;
    migrations.to_version(&mut db, 30)?;
    db.execute_batch(BOITES_DE_TEST)?;
    lettre(&db, 1, 1, "fil-a", "noa@recette.test", "Devis du jardin")?;
    db.execute(
        "INSERT INTO messages(account_id,folder_id,uidvalidity,uid,thread_id,sender_address,
         sender_name,subject,received_at,recipients,flags,size,has_attachments,snippet)
         VALUES(2,3,1,1,'fil-b',NULL,NULL,'Sans adresse',1,'pas du JSON','[]',1,0,'')",
        [],
    )?;
    migrations.to_latest(&mut db)?;
    let ligne = |rowid: i64| -> rusqlite::Result<(String, String, String, String, String)> {
        db.query_row(
            "SELECT CAST(account AS TEXT),subject,sender,recipients,body FROM message_search
             WHERE rowid=?1",
            [rowid],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
    };
    let premiere: i64 = db.query_row("SELECT rowid FROM messages WHERE folder_id=1", [], |r| {
        r.get(0)
    })?;
    assert_eq!(
        ligne(premiere)?,
        (
            "1".into(),
            "Devis du jardin".into(),
            "Noa noa@recette.test".into(),
            "Léa Rivière lea@recette.test".into(),
            String::new()
        )
    );
    let seconde: i64 = db.query_row("SELECT rowid FROM messages WHERE folder_id=3", [], |r| {
        r.get(0)
    })?;
    assert_eq!(
        ligne(seconde)?,
        (
            "2".into(),
            "Sans adresse".into(),
            String::new(),
            String::new(),
            String::new()
        )
    );
    Ok(())
}

#[tokio::test]
async fn pannes_recherche_pendant_la_reconstruction_de_l_index() -> Result<(), Error> {
    use crate::{
        recherche::reconstruction::{Avancement, Reconstructions},
        test_support::tenir_l_ecriture,
    };
    let (app, router) = boites()?;
    {
        let db = app.db.writer()?;
        // Toutes ces lettres précèdent le repère d’Alice : elles vont en Réception.
        db.execute(
            "UPDATE inbox_markers SET uidnext=1000 WHERE account_id=1",
            [],
        )?;
        for uid in 1..=600 {
            lettre(
                &db,
                1,
                uid,
                &format!("fil-{uid:03}"),
                "noa@recette.test",
                "Relevé",
            )?;
        }
        lettre(
            &db,
            1,
            601,
            "fil-jardin",
            "noa@recette.test",
            "Devis du jardin",
        )?;
        texte(&db, 1, 601, "Tondeuse comprise.")?;
    }
    let jardin = || chercher(&router, "jardin tondeuse", "perimetre=reception");
    assert_eq!(fils(&jardin().await?), ["fil-jardin"]);

    let suivi = Reconstructions::default();
    assert!(suivi.lancer(app.db.clone(), 1));
    let lot_fait = |avancement: Option<Avancement>| matches!(avancement, Some(Avancement::EnCours { faites, .. }) if faites > 0);
    tokio::time::timeout(std::time::Duration::from_secs(30), async {
        while !lot_fait(suivi.lire(1)) {
            tokio::time::sleep(std::time::Duration::from_millis(1)).await;
        }
    })
    .await?;
    // Entre deux lots, la recherche lit l’index en place et rend les mêmes fils.
    let liberer = tenir_l_ecriture(&app.db)?;
    let Some(Avancement::EnCours { faites, total }) = suivi.lire(1) else {
        panic!("La reconstruction devait être en cours.");
    };
    assert!(0 < faites && faites < total, "{faites}/{total}");
    assert_eq!(fils(&jardin().await?), ["fil-jardin"]);
    assert_eq!(
        fils(&chercher(&router, "relevé", "perimetre=reception&taille=5").await?).len(),
        5
    );
    liberer()?;
    tokio::time::timeout(std::time::Duration::from_secs(30), async {
        while matches!(suivi.lire(1), Some(Avancement::EnCours { .. })) {
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
    })
    .await?;
    assert!(matches!(
        suivi.lire(1),
        Some(Avancement::Terminee { lettres: 601, .. })
    ));
    assert_eq!(fils(&jardin().await?), ["fil-jardin"]);
    Ok(())
}
