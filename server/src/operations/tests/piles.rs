use super::*;
use crate::operations::stockage::Pile;

fn marque(id: &str, genre: Genre, pile: Pile, fils: &[&str]) -> Demande {
    Demande {
        pile: Some(pile),
        ..demande(id, genre, Some("reception"), fils)
    }
}

fn etat(app: &TestApp, compte: i64) -> Result<Vec<(String, String)>, Error> {
    let db = app.db.reader()?;
    Ok(db
        .prepare("SELECT thread_id,mark FROM thread_marks WHERE account_id=?1 ORDER BY thread_id")?
        .query_map([compte], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?)
}

#[test]
fn les_piles_sont_locales_au_compte_rejouables_et_persistantes() -> Result<(), Error> {
    let app = boite()?;
    let avant = revision(&app, ALICE)?;
    app.db.writer()?.execute(
        "UPDATE messages SET own_destination='flux' WHERE folder_id=1 AND uid=3",
        [],
    )?;
    let initial = drapeaux(&app, INBOX, 3)?;
    let pose = marque(
        A,
        Genre::MarquerPile,
        Pile::RepondrePlusTard,
        &["1/fil", "2/prive"],
    );
    let reponse = enregistrer(&app, ALICE, &pose)?;
    assert_eq!(
        resultats(&reponse),
        [("1/fil", "confirme"), ("2/prive", "absent")]
    );
    assert!(reponse["revision"].as_i64().unwrap() > avant);
    let revision_pose = revision(&app, ALICE)?;
    assert_eq!(enregistrer(&app, ALICE, &pose)?, reponse);
    assert_eq!(revision(&app, ALICE)?, revision_pose);
    assert!(prochain(&app.db, ALICE)?.is_none());
    let app = app.reopen()?;
    assert_eq!(
        etat(&app, ALICE)?,
        [("1/fil".into(), "repondre_plus_tard".into())]
    );
    assert!(etat(&app, BOB)?.is_empty());
    let mouvement = marque(B, Genre::MarquerPile, Pile::DeCote, &["1/fil"]);
    assert_eq!(enregistrer(&app, ALICE, &mouvement)?["etat"], "confirmee");
    let retard = marque(C, Genre::RetirerPile, Pile::RepondrePlusTard, &["1/fil"]);
    enregistrer(&app, ALICE, &retard)?;
    assert_eq!(etat(&app, ALICE)?, [("1/fil".into(), "de_cote".into())]);
    let garde: String = app.db.reader()?.query_row(
        "SELECT own_destination FROM messages WHERE folder_id=1 AND uid=3",
        [],
        |r| r.get(0),
    )?;
    assert_eq!(garde, "flux");
    assert_eq!(drapeaux(&app, INBOX, 3)?, initial);
    let retirer = marque(
        "0190a1b2-0000-7000-8000-00000000000d",
        Genre::RetirerPile,
        Pile::DeCote,
        &["1/fil"],
    );
    enregistrer(&app, ALICE, &retirer)?;
    assert!(etat(&app, ALICE)?.is_empty());
    assert!(comptes_en_attente(&app.db)?.is_empty());
    Ok(())
}

#[test]
fn la_marque_suit_la_fusion_des_fils_et_les_lettres_visibles() -> Result<(), Error> {
    let app = boite()?;
    enregistrer(
        &app,
        ALICE,
        &marque(A, Genre::MarquerPile, Pile::DeCote, &["1/fil"]),
    )?;
    app.db.writer()?.execute(
        "UPDATE messages SET thread_id='reunis' WHERE account_id=1 AND thread_id='1/fil'",
        [],
    )?;
    assert_eq!(etat(&app, ALICE)?, [("reunis".into(), "de_cote".into())]);
    let lu = demande(B, Genre::Lu, Some("de_cote"), &["reunis"]);
    let reponse = enregistrer(&app, ALICE, &lu)?;
    assert_eq!(reponse["etat"], "en_attente");
    assert_eq!(prochain(&app.db, ALICE)?.unwrap().uids, [3, 4]);
    assert!(demande(C, Genre::MarquerPile, Some("reception"), &["reunis"]).sans_classement());
    Ok(())
}
