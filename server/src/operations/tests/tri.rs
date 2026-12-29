use super::{
    A, ALICE, B, BOB, Genre,
    archivage::{arrivee, deplacees, lettres},
    boite, conclure, connue,
    corbeille::DOSSIERS,
    demande, enregistrer, prochain, resultats, revision,
};
use crate::operations::Sort;
use crate::{Error, test_support::TestApp};
use serde_json::Value;

fn attente() -> Result<TestApp, Error> {
    let app = boite()?;
    let db = app.db.writer()?;
    db.execute_batch(
        "INSERT INTO sender_decisions(account_id,address) VALUES
            (1,'lea@recette.test'),(2,'lea@recette.test'),(1,'kim@recette.test');
         INSERT INTO sender_decisions(account_id,address,state) VALUES
            (1,'noa@recette.test','accepte'),(1,'sam@recette.test','refuse');
         INSERT INTO messages(account_id,folder_id,uidvalidity,uid,thread_id,sender_address,
            subject,received_at,recipients,flags,size,has_attachments,snippet) VALUES
            (1,1,1,9,'mixte','lea@recette.test','Avant',100,'{}','[]',1,0,''),
            (1,1,1,10,'mixte','lea@recette.test','Après',101,'{}','[]',1,0,''),
            (1,1,1,11,'mixte','noa@recette.test','Admis',102,'{}','[]',1,0,''),
            (1,1,1,12,'mixte','sam@recette.test','Refusé',103,'{}','[]',1,0,''),
            (1,1,1,13,'autre','kim@recette.test','Autre',104,'{}','[]',1,0,''),
            (2,3,1,10,'prive','lea@recette.test','Autre boîte',105,'{}','[]',1,0,'');",
    )?;
    drop(db);
    Ok(app)
}

fn nouvelle(app: &TestApp) -> Result<(), Error> {
    app.db.writer()?.execute_batch(
        "INSERT INTO messages(account_id,folder_id,uidvalidity,uid,thread_id,sender_address,
            subject,received_at,recipients,flags,size,has_attachments,snippet)
         VALUES (1,1,1,14,'suite','lea@recette.test','Suite',106,'{}','[]',1,0,'');",
    )?;
    Ok(())
}

#[test]
fn vide_seulement_les_lettres_en_attente_et_redemande_le_tri_au_prochain_envoi() -> Result<(), Error>
{
    let app = attente()?;
    let cible = format!("tri/1/{}", revision(&app, ALICE)?);
    let vider = demande(A, Genre::Corbeille, Some("tri"), &[&cible]);
    assert_eq!(enregistrer(&app, ALICE, &vider)?, "Corbeille");
    app.db.writer()?.execute_batch(DOSSIERS)?;
    let cible = format!("tri/1/{}", revision(&app, ALICE)?);
    let vider = demande(A, Genre::Corbeille, Some("tri"), &[&cible]);
    assert_eq!(enregistrer(&app, ALICE, &vider)?["etat"], "en_attente");
    let lot = prochain(&app.db, ALICE)?.unwrap();
    assert_eq!(arrivee(&lot), Some("Papierkorb"));
    assert_eq!(lot.uids, [10, 13]);
    assert_eq!(
        lettres(&app, "mixte")?,
        [
            (1, 1, 9, false),
            (1, 1, 10, true),
            (1, 1, 11, false),
            (1, 1, 12, false)
        ]
    );
    assert!(prochain(&app.db, BOB)?.is_none());
    conclure(
        &app.db,
        ALICE,
        &lot,
        &deplacees(9, &[(10, Sort::Partie(Some(51))), (13, Sort::Restee)]),
    )?;
    assert_eq!(
        resultats(&connue(&app, ALICE, A)?),
        [(cible.as_str(), "partiel")]
    );
    nouvelle(&app)?;
    // Même requête après une réponse perdue, sans déplacer le prochain envoi.
    assert_eq!(enregistrer(&app, ALICE, &vider)?, connue(&app, ALICE, A)?);
    let restants = app
        .db
        .reader()?
        .prepare(
            "SELECT account_id,uid FROM routed_messages
        WHERE screening_state='en_attente' ORDER BY account_id,uid",
        )?
        .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))?
        .collect::<Result<Vec<_>, _>>()?;
    assert_eq!(restants, [(1, 13), (1, 14), (2, 10)]);
    Ok(())
}

#[test]
fn invalide_la_confirmation_sur_arrivee_meme_pour_un_expediteur_deja_affiche() -> Result<(), Error>
{
    let app = attente()?;
    app.db.writer()?.execute_batch(DOSSIERS)?;
    let cible = format!("tri/1/{}", revision(&app, ALICE)?);
    nouvelle(&app)?;
    let revision = revision(&app, ALICE)?;
    let bonne = format!("tri/1/{revision}");
    let autre = format!("tri/2/{revision}");
    for cibles in [vec![&cible[..]], vec![&autre], vec![&bonne, &bonne]] {
        let vider = demande(B, Genre::Corbeille, Some("tri"), &cibles);
        assert_eq!(enregistrer(&app, ALICE, &vider)?, "TriModifie");
        assert_eq!(connue(&app, ALICE, B)?, Value::Null);
    }
    assert!(prochain(&app.db, ALICE)?.is_none());
    Ok(())
}

#[test]
fn la_recherche_elargie_au_tri_ne_vide_ni_les_autres_fils_ni_les_autres_boites() -> Result<(), Error>
{
    for (vue, attendus) in [
        ("recherche", vec![9, 11]),
        ("recherche_tri", vec![9, 10, 11, 12]),
    ] {
        let app = attente()?;
        app.db.writer()?.execute_batch(DOSSIERS)?;
        let lot = demande(A, Genre::Corbeille, Some(vue), &["mixte", "prive"]);
        let operation = enregistrer(&app, ALICE, &lot)?;
        assert_eq!(
            resultats(&operation),
            [("mixte", "en_attente"), ("prive", "absent")]
        );
        assert_eq!(prochain(&app.db, ALICE)?.unwrap().uids, attendus);
    }
    Ok(())
}
