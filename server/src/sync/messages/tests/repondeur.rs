use super::*;
use crate::{absence::envoi::actif, brouillons::envoi};

fn installer(db: &Connection) -> Result<Mailbox, Error> {
    setup(db);
    db.execute_batch(
        "UPDATE accounts SET address='b@recette.test' WHERE id=1;
    INSERT INTO away_settings VALUES(1,1,0,'De retour lundi.',1,NULL,NULL)",
    )?;
    assert!(actif(db, 1)?);
    assert!(!actif(db, 2)?);
    Ok(mailboxes(db, 1)?.remove(0))
}

fn lettre(uid: u32) -> Header {
    let m = message(
        uid,
        "\"<parent@recette.test>\"",
        "NIL",
        "\r\nReturn-Path: <a@recette.test>",
    );
    assert!(m.repondable);
    m
}

#[test]
fn une_reponse_par_semaine_sans_citer_le_courrier() -> Result<(), Error> {
    let app = TestApp::new()?;
    {
        let mut db = app.db.writer()?;
        let reception = installer(&db)?;
        assert!(!save_batch(&mut db, &reception, &[lettre(4)])?);
        assert!(!save_batch(
            &mut db,
            &reception,
            &[message(7, "NIL", "NIL", "")]
        )?);
        assert!(save_batch(&mut db, &reception, &[lettre(5), lettre(6)])?);
        assert!(!save_batch(&mut db, &reception, &[lettre(8)])?);
    }
    let t = envoi::prochain(&app.db, 1)?.unwrap();
    assert!(t.automatique);
    assert_eq!(t.adresse, "b@recette.test");
    assert_eq!(t.destinataires, ["a@recette.test"]);
    let brut = String::from_utf8(t.mime)?;
    for champ in [
        "Auto-Submitted: auto-replied",
        "X-Auto-Response-Suppress: All",
        "In-Reply-To: <parent@recette.test>",
        "De retour lundi.",
    ] {
        assert!(brut.contains(champ), "{brut}");
    }
    assert!(!brut.contains("Même objet"));
    assert!(envoi::tentative(&app.db, 1, &t.id)?);
    envoi::donnees_envoyees(&app.db, 1, &t.id)?;
    envoi::conclure(&app.db, 1, &t.id, &envoi::Issue::Acceptee(vec![]))?;
    let mut db = app.db.writer()?;
    assert_eq!(
        db.query_row("SELECT state FROM outbox", [], |r| r.get::<_, String>(0))?,
        "accepte"
    );
    let reception = mailboxes(&db, 1)?.remove(0);
    db.execute_batch("UPDATE away_recent SET reserved_at=unixepoch()-604800")?;
    assert!(!save_batch(&mut db, &reception, &[lettre(5)])?);
    assert!(save_batch(&mut db, &reception, &[lettre(9)])?);
    assert_eq!(
        db.query_row("SELECT count(*) FROM outbox", [], |r| r.get::<_, i64>(0))?,
        2
    );
    Ok(())
}

#[test]
fn ne_repond_ni_aux_reconstructions_ni_aux_arrivees_hors_periode() -> Result<(), Error> {
    let app = TestApp::new()?;
    let mut db = app.db.writer()?;
    let mut reception = installer(&db)?;
    reception.reconstruction = true;
    assert!(!save_batch(&mut db, &reception, &[lettre(5)])?);
    reception.reconstruction = false;
    db.execute_batch("UPDATE away_settings SET enabled_at=unixepoch()")?;
    assert!(!save_batch(&mut db, &reception, &[lettre(6)])?);
    db.execute_batch("UPDATE away_settings SET enabled_at=0,starts_at=unixepoch()+1000")?;
    assert!(!actif(&db, reception.account)?);
    assert!(!save_batch(&mut db, &reception, &[lettre(7)])?);
    db.execute_batch("UPDATE away_settings SET starts_at=NULL,ends_at=unixepoch()")?;
    assert!(!actif(&db, reception.account)?);
    assert!(!save_batch(&mut db, &reception, &[lettre(8)])?);
    db.execute_batch("UPDATE away_settings SET ends_at=NULL,include_pending=0")?;
    assert!(!save_batch(&mut db, &reception, &[lettre(9)])?);
    db.execute_batch("UPDATE sender_decisions SET state='accepte',destination='reception'")?;
    let mut courrier = lettre(10);
    courrier.flags = vec!["$Junk".into()];
    assert!(!save_batch(&mut db, &reception, &[courrier])?);
    let mut recu = lettre(11);
    recu.subject = "Votre reçu".into();
    assert!(!save_batch(&mut db, &reception, &[recu])?);
    assert!(save_batch(&mut db, &reception, &[lettre(12)])?);
    Ok(())
}

#[test]
fn revoit_le_tri_et_l_activation_avant_la_remise() -> Result<(), Error> {
    let app = TestApp::new()?;
    let reception = installer(&*app.db.writer()?)?;
    assert!(save_batch(
        &mut *app.db.writer()?,
        &reception,
        &[lettre(5)]
    )?);
    let t = envoi::prochain(&app.db, 1)?.unwrap();
    app.db
        .writer()?
        .execute_batch("UPDATE sender_decisions SET state='refuse',destination='flux'")?;
    assert!(!envoi::tentative(&app.db, 1, &t.id)?);
    {
        let mut db = app.db.writer()?;
        assert!(!save_batch(&mut db, &reception, &[lettre(6)])?);
        db.execute_batch("UPDATE sender_decisions SET state='accepte',destination='reception'")?;
        assert!(save_batch(&mut db, &reception, &[lettre(7)])?);
    }
    let t = envoi::prochain(&app.db, 1)?.unwrap();
    assert!(envoi::tentative(&app.db, 1, &t.id)?);
    app.db
        .writer()?
        .execute_batch("UPDATE away_settings SET enabled=0")?;
    assert!(envoi::donnees_envoyees(&app.db, reception.account, &t.id).is_err());
    assert_eq!(
        app.db
            .reader()?
            .query_row("SELECT state FROM outbox WHERE id=?1", [&t.id], |r| r
                .get::<_, String>(0))?,
        "annule"
    );
    assert!(envoi::prochain(&app.db, reception.account)?.is_none());
    Ok(())
}

#[test]
fn ordre_d_arrivee_pour_le_premier_mail_seulement_apres_le_rattachement() -> Result<(), Error> {
    let app = TestApp::new()?;
    let mut boite = installer(&*app.db.writer()?)?;
    let ordonner = |boite: &Mailbox, ids: &mut [u32]| ordonner_arrivees(&app.db, boite, ids);
    let mut ids = [9, 8, 5, 4, 3];
    boite.reconstruction = true;
    assert_eq!(ordonner(&boite, &mut ids)?, 0);
    boite.reconstruction = false;
    assert_eq!(ordonner(&boite, &mut [5])?, 1);
    assert_eq!(ordonner(&boite, &mut ids[3..])?, 0);
    assert_eq!(ordonner(&boite, &mut ids)?, 3);
    assert_eq!(ids, [5, 8, 9, 4, 3]);
    app.db
        .writer()?
        .execute_batch("UPDATE away_settings SET enabled=0")?;
    assert_eq!(ordonner(&boite, &mut [8, 7])?, 0);
    boite.screen_from = None;
    assert_eq!(ordonner(&boite, &mut ids)?, 0);
    Ok(())
}
