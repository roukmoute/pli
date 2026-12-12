//! Une réponse envoyée depuis « Répondre à la suite » sort son fil de la pile, une fois
//! la lettre acceptée par le relais.

use super::*;

type Marques = Vec<(i64, String, String)>;

// Deux fils d’Alice attendent dans « Répondre plus tard », et Bob a un fil du même nom.
// A répond à une lettre que le fil `1/fil` a reprise depuis la préparation de la réponse,
// B à une lettre du fil `1/devis`.
fn pile() -> Result<TestApp, Error> {
    let app = banc()?;
    app.db.writer()?.execute_batch(&format!(
        "INSERT INTO messages(account_id,folder_id,uidvalidity,uid,thread_id,subject,
            received_at,recipients,flags,size,has_attachments,snippet) VALUES
            (1,2,1,7,'1/fil','Plan',100,'{{}}','[]',5,0,''),
            (1,2,1,8,'1/devis','Devis',101,'{{}}','[]',5,0,'');
        INSERT INTO thread_marks VALUES(1,'1/fil','repondre_plus_tard'),
            (1,'1/devis','repondre_plus_tard'),(2,'1/fil','repondre_plus_tard');
        UPDATE drafts SET origin='2-1-7',origin_thread='1/ancien' WHERE account_id=1 AND id='{A}';
        UPDATE drafts SET origin='2-1-8',origin_thread='1/devis' WHERE account_id=1 AND id='{B}';"
    ))?;
    Ok(app)
}

fn marques(app: &TestApp) -> Result<Marques, Error> {
    let db = app.db.reader()?;
    Ok(db
        .prepare(
            "SELECT account_id,thread_id,mark FROM thread_marks ORDER BY account_id,thread_id",
        )?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<rusqlite::Result<_>>()?)
}

fn sans(avant: &Marques, compte: i64, fil: &str) -> Marques {
    avant
        .iter()
        .filter(|(c, f, _)| (*c, f.as_str()) != (compte, fil))
        .cloned()
        .collect()
}

fn sortir(op: &str) -> Demande {
    Demande {
        sortir_de_la_pile: true,
        ..demande(op)
    }
}

fn soumettre(app: &TestApp, id: &str, d: &Demande) -> Result<(), Error> {
    recu(file::inscrire(&app.db, COMPTE_ALICE, id, ALICE, d, None)?);
    assert!(tentative(&app.db, COMPTE_ALICE, &d.operation)?);
    Ok(())
}

fn conclure_par(app: &TestApp, op: &str, issue: Soumission) -> Result<String, Error> {
    conclure(&app.db, COMPTE_ALICE, op, &issue)?;
    Ok(file::lire(&*app.db.reader()?, COMPTE_ALICE, op)?
        .unwrap()
        .etat)
}

#[test]
fn une_reponse_acceptee_sort_de_la_pile_le_fil_ou_se_lit_sa_lettre_et_lui_seul() -> Result<(), Error>
{
    let app = pile()?;
    let avant = marques(&app)?;
    soumettre(&app, A, &sortir(OP))?;
    // Tant que le relais n’a pas pris la lettre, le fil reste dans la pile.
    assert_eq!(marques(&app)?, avant);
    let etat = conclure_par(&app, OP, Soumission::Acceptee(Vec::new()))?;
    assert_eq!(etat, "accepte");
    assert_eq!(marques(&app)?, sans(&avant, COMPTE_ALICE, "1/fil"));
    Ok(())
}

#[test]
fn un_refus_ou_un_envoi_a_verifier_laisse_le_fil_dans_la_pile() -> Result<(), Error> {
    let app = pile()?;
    let avant = marques(&app)?;
    soumettre(&app, A, &sortir(OP))?;
    let refus = Soumission::Refusee(Echec::Definitive, Vec::new());
    assert_eq!(conclure_par(&app, OP, refus)?, "refuse");
    soumettre(&app, B, &sortir(AUTRE))?;
    donnees_envoyees(&app.db, COMPTE_ALICE, AUTRE)?;
    let incertaine = Soumission::Incertaine(Vec::new());
    assert_eq!(conclure_par(&app, AUTRE, incertaine)?, "incertain");
    assert_eq!(marques(&app)?, avant);
    // Confirmé, l’envoi à vérifier sort son fil. Le refus garde le sien.
    file::decider(&app.db, COMPTE_ALICE, AUTRE, false)?;
    assert_eq!(marques(&app)?, sans(&avant, COMPTE_ALICE, "1/devis"));
    Ok(())
}

#[test]
fn une_relance_depuis_la_suite_sort_le_fil_une_fois_la_lettre_retrouvee_dans_envoyes()
-> Result<(), Error> {
    let app = pile()?;
    let avant = marques(&app)?;
    soumettre(&app, A, &demande(OP))?;
    let refus = Soumission::Refusee(Echec::Definitive, Vec::new());
    assert_eq!(conclure_par(&app, OP, refus)?, "refuse");
    // La relance reprend le même envoi et retient le fil à sortir.
    let relance = recu(file::inscrire(
        &app.db,
        COMPTE_ALICE,
        A,
        ALICE,
        &sortir(AUTRE),
        None,
    )?);
    assert_eq!(
        (relance.id.as_str(), relance.etat.as_str()),
        (OP, "en_attente")
    );
    assert!(tentative(&app.db, COMPTE_ALICE, OP)?);
    donnees_envoyees(&app.db, COMPTE_ALICE, OP)?;
    let incertaine = Soumission::Incertaine(Vec::new());
    assert_eq!(conclure_par(&app, OP, incertaine)?, "incertain");
    assert_eq!(marques(&app)?, avant);
    retrouve(&app.db, COMPTE_ALICE, OP)?;
    assert_eq!(marques(&app)?, sans(&avant, COMPTE_ALICE, "1/fil"));
    Ok(())
}

#[test]
fn sans_la_commande_le_fil_reste_et_mis_de_cote_il_y_reste() -> Result<(), Error> {
    let app = pile()?;
    let avant = marques(&app)?;
    soumettre(&app, B, &demande(AUTRE))?;
    conclure_par(&app, AUTRE, Soumission::Acceptee(Vec::new()))?;
    assert_eq!(marques(&app)?, avant);
    soumettre(&app, A, &sortir(OP))?;
    app.db.writer()?.execute(
        "UPDATE thread_marks SET mark='de_cote' WHERE (account_id,thread_id)=(1,'1/fil')",
        [],
    )?;
    let de_cote = marques(&app)?;
    conclure_par(&app, OP, Soumission::Acceptee(Vec::new()))?;
    assert_eq!(marques(&app)?, de_cote);
    Ok(())
}

#[test]
fn une_lettre_illisible_designe_le_fil_retenu_a_la_preparation_et_sans_origine_aucun()
-> Result<(), Error> {
    let app = pile()?;
    let avant = marques(&app)?;
    app.db.writer()?.execute_batch(&format!(
        "UPDATE drafts SET origin=NULL,origin_thread=NULL WHERE account_id=1 AND id='{A}';
         UPDATE drafts SET origin='2-1-99' WHERE account_id=1 AND id='{B}';"
    ))?;
    soumettre(&app, A, &sortir(OP))?;
    conclure_par(&app, OP, Soumission::Acceptee(Vec::new()))?;
    assert_eq!(marques(&app)?, avant);
    soumettre(&app, B, &sortir(AUTRE))?;
    conclure_par(&app, AUTRE, Soumission::Acceptee(Vec::new()))?;
    assert_eq!(marques(&app)?, sans(&avant, COMPTE_ALICE, "1/devis"));
    Ok(())
}
