//! Issues d’une soumission : refus classés, essais repoussés et envois à vérifier.

use super::*;
use crate::brouillons::stockage;

/// Rend dû le prochain essai de chaque envoi, comme si son heure était venue.
fn echoir(app: &TestApp) -> Result<(), Error> {
    app.db
        .writer()?
        .execute_batch("UPDATE outbox SET next_attempt=unixepoch()")?;
    Ok(())
}

fn reponse(adresse: &str, code: u16) -> Reponse {
    Reponse {
        adresse: adresse.into(),
        code,
        texte: "Réponse du relais".into(),
    }
}

fn soumis(app: &TestApp, id: &str, op: &str) -> Result<(), Error> {
    recu(file::inscrire(
        &app.db,
        COMPTE_ALICE,
        id,
        ALICE,
        &demande(op),
        None,
    )?);
    assert!(tentative(&app.db, COMPTE_ALICE, op)?);
    Ok(())
}

fn lire(app: &TestApp, op: &str) -> Result<Recu, Error> {
    Ok(file::lire(&*app.db.reader()?, COMPTE_ALICE, op)?.unwrap())
}

fn message_id(app: &TestApp, op: &str) -> Result<String, Error> {
    Ok(app.db.reader()?.query_row(
        "SELECT message_id FROM outbox WHERE account_id=1 AND id=?1",
        [op],
        |r| r.get(0),
    )?)
}

#[test]
fn une_tentative_interrompue_avant_la_remise_repart_et_apres_est_a_verifier() -> Result<(), Error> {
    let app = banc()?;
    soumis(&app, A, OP)?;
    soumis(&app, B, AUTRE)?;
    donnees_envoyees(&app.db, COMPTE_ALICE, AUTRE)?;
    let app = app.reopen()?;
    assert_eq!(reprendre(&app.db)?, [1]);
    assert_eq!(lire(&app, OP)?.etat, "en_attente");
    assert_eq!(lire(&app, AUTRE)?.etat, "incertain");
    // Une nouvelle tentative efface la trace laissée par la précédente.
    assert!(tentative(&app.db, COMPTE_ALICE, OP)?);
    donnees_envoyees(&app.db, COMPTE_ALICE, OP)?;
    let temporaire = Soumission::Refusee(Echec::Temporaire, Vec::new());
    conclure(&app.db, COMPTE_ALICE, OP, &temporaire)?;
    // L’essai repoussé ne commence pas avant son heure.
    assert!(!tentative(&app.db, COMPTE_ALICE, OP)?);
    echoir(&app)?;
    assert!(tentative(&app.db, COMPTE_ALICE, OP)?);
    let app = app.reopen()?;
    reprendre(&app.db)?;
    assert_eq!(lire(&app, OP)?.etat, "en_attente");
    Ok(())
}

#[test]
fn un_refus_temporaire_repousse_l_essai_de_plus_en_plus_loin_puis_rend_le_brouillon()
-> Result<(), Error> {
    let app = banc()?;
    recu(file::inscrire(
        &app.db,
        COMPTE_ALICE,
        A,
        ALICE,
        &demande(OP),
        None,
    )?);
    let temporaire = Soumission::Refusee(Echec::Temporaire, vec![reponse(BOB, 451)]);
    // L’attente se compte en minutes, arrondies pour ignorer la seconde écoulée.
    let minutes = || -> Result<i64, Error> {
        Ok(app.db.reader()?.query_row(
            "SELECT (next_attempt-unixepoch()+30)/60 FROM outbox WHERE id=?1",
            [OP],
            |r| r.get(0),
        )?)
    };
    for attente in [1, 4, 16, 64] {
        assert!(tentative(&app.db, COMPTE_ALICE, OP)?);
        conclure(&app.db, COMPTE_ALICE, OP, &temporaire)?;
        assert_eq!(minutes()?, attente);
        let recu = lire(&app, OP)?;
        assert_eq!(
            (recu.etat.as_str(), recu.echec.as_deref()),
            ("en_attente", Some("temporaire"))
        );
        assert!(recu.prochain_essai.is_some());
        assert_eq!(recu.destinataires, [reponse(BOB, 451)]);
        // L’essai suivant attend son heure, et la file sait combien de temps l’attendre.
        assert!(prochain(&app.db, COMPTE_ALICE)?.is_none());
        assert!(!tentative(&app.db, COMPTE_ALICE, OP)?);
        assert!(prochaine_echeance(&app.db, COMPTE_ALICE)?.is_some_and(|s| s > 0));
        echoir(&app)?;
    }
    assert_eq!(prochain(&app.db, COMPTE_ALICE)?.unwrap().id, OP);
    assert!(tentative(&app.db, COMPTE_ALICE, OP)?);
    conclure(&app.db, COMPTE_ALICE, OP, &temporaire)?;
    let recu = lire(&app, OP)?;
    assert_eq!(
        (
            recu.etat.as_str(),
            recu.echec.as_deref(),
            recu.prochain_essai
        ),
        ("refuse", Some("temporaire"), None)
    );
    assert_eq!(prochaine_echeance(&app.db, COMPTE_ALICE)?, None);
    Ok(())
}

#[test]
fn un_refus_definitif_rend_le_brouillon_intact_et_permet_un_nouvel_envoi() -> Result<(), Error> {
    let app = banc()?;
    soumis(&app, A, OP)?;
    let reponses = vec![reponse(BOB, 250), reponse("discret@recette.test", 550)];
    let refus = Soumission::Refusee(Echec::Destinataire, reponses.clone());
    conclure(&app.db, COMPTE_ALICE, OP, &refus)?;
    let recu = lire(&app, OP)?;
    assert_eq!(
        (
            recu.etat.as_str(),
            recu.echec.as_deref(),
            recu.prochain_essai
        ),
        ("refuse", Some("destinataire"), None)
    );
    assert_eq!(recu.destinataires, reponses);
    assert!(prochain(&app.db, COMPTE_ALICE)?.is_none());
    let b = stockage::lire(&*app.db.reader()?, COMPTE_ALICE, A)?.unwrap();
    assert_eq!(
        (b.version, b.objet.as_str(), b.texte.as_str()),
        (1, "Objet", "Texte")
    );
    // Rejouer la demande rend le même refus ; une nouvelle demande relance l’envoi.
    let f = |op| file::inscrire(&app.db, COMPTE_ALICE, A, ALICE, &demande(op), None);
    assert_eq!(super::recu(f(OP)?).etat, "refuse");
    let avant = message_id(&app, OP)?;
    let relance = super::recu(f(AUTRE)?);
    assert_eq!(
        (relance.id.as_str(), relance.etat.as_str()),
        (OP, "en_attente")
    );
    let recu = lire(&app, AUTRE)?;
    assert_eq!(
        (recu.etat.as_str(), recu.echec, recu.destinataires.len()),
        ("en_attente", None, 0)
    );
    let t = prochain(&app.db, COMPTE_ALICE)?.unwrap();
    assert_eq!((t.id.as_str(), t.message_id.as_str()), (OP, avant.as_str()));
    // Un envoi relancé ou accepté reste unique : une autre demande le retrouve.
    assert_eq!(super::recu(f(B)?).id, OP);
    Ok(())
}

#[test]
fn un_envoi_a_verifier_ne_repart_que_sur_decision_et_garde_son_message_id() -> Result<(), Error> {
    let app = banc()?;
    let incertaine = Soumission::Incertaine(vec![reponse(BOB, 250)]);
    for (id, op) in [(A, OP), (B, AUTRE)] {
        soumis(&app, id, op)?;
        donnees_envoyees(&app.db, COMPTE_ALICE, op)?;
        conclure(&app.db, COMPTE_ALICE, op, &incertaine)?;
    }
    let recu = lire(&app, OP)?;
    assert_eq!(
        (recu.etat.as_str(), recu.echec, recu.prochain_essai),
        ("incertain", None, None)
    );
    assert_eq!(recu.destinataires, [reponse(BOB, 250)]);
    // La file ne propose qu’une recherche dans Envoyés, réservée quelques secondes.
    let t = prochain(&app.db, COMPTE_ALICE)?.unwrap();
    assert_eq!((t.id.as_str(), t.etat.as_str()), (OP, "incertain"));
    assert!(!tentative(&app.db, COMPTE_ALICE, OP)?);
    assert!(reserver_verification(&app.db, COMPTE_ALICE, OP)?);
    assert!(!reserver_verification(&app.db, COMPTE_ALICE, OP)?);
    assert!(reserver_verification(&app.db, COMPTE_ALICE, AUTRE)?);
    assert!(prochain(&app.db, COMPTE_ALICE)?.is_none());
    assert!(!copies_a_reprendre(&app.db, COMPTE_ALICE)?);
    assert_eq!(prochaine_echeance(&app.db, COMPTE_ALICE)?, None);
    // Retrouvée dans Envoyés, la lettre est acceptée et part aussitôt au classement.
    retrouve(&app.db, COMPTE_ALICE, OP)?;
    let t = prochain(&app.db, COMPTE_ALICE)?.unwrap();
    assert_eq!((t.id.as_str(), t.etat.as_str()), (OP, "accepte"));
    // Une décision, de l’un ou l’autre genre, ne vaut que pour un envoi à vérifier
    // de son propre compte.
    for renvoyer in [false, true] {
        assert_eq!(
            file::decider(&app.db, COMPTE_ALICE, OP, renvoyer)?
                .unwrap()
                .etat,
            "accepte"
        );
        assert!(file::decider(&app.db, COMPTE_BOB, AUTRE, renvoyer)?.is_none());
        assert!(file::decider(&app.db, COMPTE_ALICE, "inconnu", renvoyer)?.is_none());
    }
    let avant = message_id(&app, AUTRE)?;
    let renvoi = file::decider(&app.db, COMPTE_ALICE, AUTRE, true)?.unwrap();
    assert_eq!(
        (renvoi.etat.as_str(), renvoi.destinataires.len()),
        ("en_attente", 0)
    );
    let t = prochain(&app.db, COMPTE_ALICE)?.unwrap();
    assert_eq!(
        (t.id.as_str(), t.etat.as_str(), t.message_id.as_str()),
        (AUTRE, "en_attente", avant.as_str())
    );
    // Une nouvelle incertitude se confirme : la lettre part au classement.
    assert!(tentative(&app.db, COMPTE_ALICE, AUTRE)?);
    donnees_envoyees(&app.db, COMPTE_ALICE, AUTRE)?;
    conclure(&app.db, COMPTE_ALICE, AUTRE, &incertaine)?;
    let confirme = file::decider(&app.db, COMPTE_ALICE, AUTRE, false)?.unwrap();
    assert_eq!(
        (confirme.etat.as_str(), confirme.destinataires.len()),
        ("accepte", 1)
    );
    assert!(copies_a_reprendre(&app.db, COMPTE_ALICE)?);
    Ok(())
}

#[test]
fn la_liste_montre_d_abord_les_envois_recents_du_seul_compte() -> Result<(), Error> {
    let app = banc()?;
    soumis(&app, A, OP)?;
    let refus = Soumission::Refusee(Echec::Destinataire, vec![reponse(BOB, 550)]);
    conclure(&app.db, COMPTE_ALICE, OP, &refus)?;
    app.db.writer()?.execute(
        r#"UPDATE drafts SET recipients='{"to":[{"address":"zoe@recette.test"}]}' WHERE id=?1"#,
        [B],
    )?;
    recu(file::inscrire(
        &app.db,
        COMPTE_ALICE,
        B,
        ALICE,
        &demande(AUTRE),
        None,
    )?);
    recu(file::inscrire(
        &app.db,
        COMPTE_BOB,
        A,
        BOB,
        &demande(OP),
        None,
    )?);
    let envois = file::liste(&*app.db.reader()?, COMPTE_ALICE)?;
    let resume: Vec<_> = envois
        .iter()
        .map(|e| (e.recu.id.as_str(), e.recu.etat.as_str(), e.objet.as_str()))
        .collect();
    assert_eq!(
        resume,
        [(AUTRE, "en_attente", "Objet"), (OP, "refuse", "Objet")]
    );
    assert_eq!(envois[0].adresses, ["zoe@recette.test"]);
    assert_eq!(envois[1].recu.destinataires, [reponse(BOB, 550)]);
    assert!(envois.iter().all(|e| e.date > 1_700_000_000));
    Ok(())
}
