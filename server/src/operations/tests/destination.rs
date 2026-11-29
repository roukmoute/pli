use rusqlite::params;

use super::{
    A, ALICE, ATELIER, B, C, Demande, INBOX,
    archivage::{deplacees, fils},
    boite, comptes_en_attente, connue, demande, enregistrer, resultats, revision,
};
use crate::{
    Error,
    operations::stockage::{Genre, Sort, conclure, prochain},
    test_support::TestApp,
    tri::Destination,
};

const RECEPTION: &str = "reception";
const FLUX: &str = "flux";
const JUSTIFICATIFS: &str = "justificatifs";
const LETTRE_DE_MARS: &str = "1-1-12";
const RECU: &str = "1-1-14";
const INFOLETTRE: &str = "lettre@recette.test";
const CAISSE: &str = "caisse@recette.test";

// Depuis le rattachement, une infolettre alimente le Flux et une caisse les Justificatifs.
// Une troisième adresse attend encore le tri.
fn classees() -> Result<TestApp, Error> {
    let app = boite()?;
    app.db.writer()?.execute_batch(
        "INSERT INTO sender_decisions(account_id,address,state,destination) VALUES
             (1,'lettre@recette.test','accepte','flux'),
             (1,'caisse@recette.test','accepte','justificatifs'),
             (1,'inconnue@recette.test','en_attente','reception');
         INSERT INTO messages(account_id,folder_id,uidvalidity,uid,thread_id,sender_address,subject,
             received_at,recipients,flags,size,has_attachments,snippet) VALUES
             (1,1,1,12,'1/mars','lettre@recette.test','Lettre de mars',110,'{}','[]',5,0,''),
             (1,1,1,13,'1/avril','lettre@recette.test','Lettre d’avril',111,'{}','[]',5,0,''),
             (1,1,1,14,'1/recu','caisse@recette.test','Reçu',112,'{}','[]',5,0,''),
             (1,1,1,15,'1/attente','inconnue@recette.test','Bonjour',113,'{}','[]',5,0,'');",
    )?;
    Ok(app)
}

fn classer(id: &str, vers: Destination, cibles: &[&str]) -> Demande {
    Demande {
        vers: Some(vers),
        ..demande(id, Genre::ChangerDestination, None, cibles)
    }
}

// État, destination et révision de la décision prise pour une adresse.
fn decision(app: &TestApp, adresse: &str) -> Result<(String, String, i64), Error> {
    Ok(app.db.reader()?.query_row(
        "SELECT state,destination,revision FROM sender_decisions WHERE (account_id,address)=(?1,?2)",
        params![ALICE, adresse],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )?)
}

fn epinglees(app: &TestApp) -> Result<Vec<(u32, String)>, Error> {
    let db = app.db.reader()?;
    let lettres = db
        .prepare(
            "SELECT uid,own_destination FROM messages
             WHERE account_id=?1 AND own_destination IS NOT NULL ORDER BY uid",
        )?
        .query_map([ALICE], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(lettres)
}

#[test]
fn changer_la_destination_d_une_lettre_laisse_celle_de_son_expediteur() -> Result<(), Error> {
    let app = classees()?;
    assert_eq!(fils(&app, FLUX)?, ["1/avril", "1/mars"]);
    assert_eq!(fils(&app, JUSTIFICATIFS)?, ["1/recu"]);
    assert_eq!(fils(&app, RECEPTION)?, ["1/fil"]);
    let avant = revision(&app, ALICE)?;

    let operation = enregistrer(&app, ALICE, &classer(A, Destination::Reception, &[RECU]))?;
    assert_eq!(operation["type"], "changer_destination");
    // Pli règle ce changement seul : il est confirmé sans attendre la messagerie.
    assert_eq!(operation["etat"], "confirmee");
    assert_eq!(resultats(&operation), [(RECU, "confirme")]);
    assert!(prochain(&app.db, ALICE)?.is_none());
    assert!(comptes_en_attente(&app.db)?.is_empty());
    assert_ne!(revision(&app, ALICE)?, avant);
    assert_eq!(operation["revision"], revision(&app, ALICE)?);
    // Le reçu quitte les Justificatifs pour la Réception. Le Flux ne bouge pas.
    assert!(fils(&app, JUSTIFICATIFS)?.is_empty());
    assert_eq!(fils(&app, RECEPTION)?, ["1/recu", "1/fil"]);
    assert_eq!(fils(&app, FLUX)?, ["1/avril", "1/mars"]);
    assert_eq!(epinglees(&app)?, [(14, RECEPTION.to_owned())]);

    // La décision prise pour la caisse reste la même : son prochain reçu suit sa règle.
    assert_eq!(
        decision(&app, CAISSE)?,
        ("accepte".to_owned(), JUSTIFICATIFS.to_owned(), 1)
    );
    app.db.writer()?.execute_batch(
        "INSERT INTO messages(account_id,folder_id,uidvalidity,uid,thread_id,sender_address,subject,
             received_at,recipients,flags,size,has_attachments,snippet) VALUES
             (1,1,1,16,'1/suivant','caisse@recette.test','Reçu suivant',114,'{}','[]',5,0,'');",
    )?;
    assert_eq!(fils(&app, JUSTIFICATIFS)?, ["1/suivant"]);
    assert_eq!(fils(&app, RECEPTION)?, ["1/recu", "1/fil"]);

    // Rejouée sous le même identifiant, la demande rend son résultat sans rien refaire.
    let apres = revision(&app, ALICE)?;
    let rejeu = enregistrer(
        &app,
        ALICE,
        &classer(A, Destination::Flux, &[LETTRE_DE_MARS]),
    )?;
    assert_eq!(rejeu["resultats"], operation["resultats"]);
    assert_eq!(connue(&app, ALICE, A)?["etat"], "confirmee");
    assert_eq!(revision(&app, ALICE)?, apres);
    assert_eq!(epinglees(&app)?, [(14, RECEPTION.to_owned())]);
    Ok(())
}

#[test]
fn une_destination_ponctuelle_prime_sur_la_decision_sans_contourner_le_tri() -> Result<(), Error> {
    let app = classees()?;
    let epingle = classer(A, Destination::Justificatifs, &[LETTRE_DE_MARS]);
    assert_eq!(enregistrer(&app, ALICE, &epingle)?["etat"], "confirmee");
    assert_eq!(fils(&app, JUSTIFICATIFS)?, ["1/recu", "1/mars"]);
    assert_eq!(fils(&app, FLUX)?, ["1/avril"]);

    // L’expéditeur change de destination : seule la lettre sans épingle le suit.
    let decider = |etat: &str, destination: &str| -> Result<(), Error> {
        app.db.writer()?.execute(
            "UPDATE sender_decisions SET state=?1,destination=?2,revision=revision+1
             WHERE address=?3",
            params![etat, destination, INFOLETTRE],
        )?;
        Ok(())
    };
    decider("accepte", RECEPTION)?;
    assert_eq!(fils(&app, RECEPTION)?, ["1/avril", "1/fil"]);
    assert_eq!(fils(&app, JUSTIFICATIFS)?, ["1/recu", "1/mars"]);
    assert!(fils(&app, FLUX)?.is_empty());

    // Refusé, il n’a plus aucune lettre lisible, épinglée ou non.
    decider("refuse", RECEPTION)?;
    assert_eq!(fils(&app, RECEPTION)?, ["1/fil"]);
    assert_eq!(fils(&app, JUSTIFICATIFS)?, ["1/recu"]);
    // De nouveau accepté, la lettre épinglée retrouve la liste choisie pour elle.
    decider("accepte", FLUX)?;
    assert_eq!(fils(&app, FLUX)?, ["1/avril"]);
    assert_eq!(fils(&app, JUSTIFICATIFS)?, ["1/recu", "1/mars"]);
    assert_eq!(
        decision(&app, INFOLETTRE)?,
        ("accepte".to_owned(), FLUX.to_owned(), 4)
    );
    Ok(())
}

#[test]
fn seule_une_lettre_admise_de_la_boite_de_reception_change_de_destination() -> Result<(), Error> {
    let app = classees()?;
    let avant = revision(&app, ALICE)?;
    // Lettre d’Atelier, lettre retenue par le tri, lettre de Bob, lettre déjà dans le Flux,
    // identifiant illisible : aucune n’a de destination à changer.
    let cibles = ["2-1-7", "1-1-15", "3-1-3", LETTRE_DE_MARS, "inconnu"];
    let refusee = enregistrer(&app, ALICE, &classer(A, Destination::Flux, &cibles))?;
    assert_eq!(refusee["etat"], "refusee");
    assert_eq!(resultats(&refusee), cibles.map(|cible| (cible, "absent")));
    assert!(epinglees(&app)?.is_empty());
    assert_eq!(revision(&app, ALICE)?, avant);
    assert_eq!(fils(&app, FLUX)?, ["1/avril", "1/mars"]);

    // Une lettre d’avant le rattachement, sans décision, se classe elle aussi.
    let ancienne = enregistrer(&app, ALICE, &classer(B, Destination::Flux, &["1-1-3"]))?;
    assert_eq!(resultats(&ancienne), [("1-1-3", "confirme")]);
    assert_eq!(fils(&app, FLUX)?, ["1/avril", "1/mars", "1/fil"]);
    // L’autre lettre du fil reste en Réception.
    assert_eq!(fils(&app, RECEPTION)?, ["1/fil"]);

    // Désigné dans une vue, un fil emmène ses lettres visibles dans cette vue.
    let fil_entier = Demande {
        vers: Some(Destination::Justificatifs),
        ..demande(C, Genre::ChangerDestination, Some(RECEPTION), &["1/fil"])
    };
    let operation = enregistrer(&app, ALICE, &fil_entier)?;
    assert_eq!(resultats(&operation), [("1/fil", "confirme")]);
    assert!(fils(&app, RECEPTION)?.is_empty());
    assert_eq!(fils(&app, JUSTIFICATIFS)?, ["1/recu", "1/fil"]);
    assert_eq!(
        epinglees(&app)?,
        [(3, FLUX.to_owned()), (4, JUSTIFICATIFS.to_owned())]
    );
    Ok(())
}

#[test]
fn une_lettre_deplacee_puis_revenue_garde_sa_destination_ponctuelle() -> Result<(), Error> {
    let app = classees()?;
    enregistrer(&app, ALICE, &classer(A, Destination::Flux, &[RECU]))?;
    assert_eq!(fils(&app, FLUX)?, ["1/recu", "1/avril", "1/mars"]);

    // Rangée dans Atelier, la lettre quitte le Flux.
    let ranger = |id, depart: &str, arrivee| Demande {
        destination: Some(arrivee),
        ..demande(id, Genre::Deplacer, Some(depart), &["1/recu"])
    };
    enregistrer(&app, ALICE, &ranger(B, FLUX, ATELIER))?;
    let lot = prochain(&app.db, ALICE)?.unwrap();
    conclure(
        &app.db,
        ALICE,
        &lot,
        &deplacees(1, &[(14, Sort::Partie(Some(20)))]),
    )?;
    assert_eq!(fils(&app, FLUX)?, ["1/avril", "1/mars"]);
    assert_eq!(fils(&app, "dossier/2")?, ["1/recu", "1/fil"]);

    // Revenue dans la boîte de réception sous un nouvel UID, elle retrouve le Flux.
    enregistrer(&app, ALICE, &ranger(C, "dossier/2", INBOX))?;
    let lot = prochain(&app.db, ALICE)?.unwrap();
    conclure(
        &app.db,
        ALICE,
        &lot,
        &deplacees(1, &[(20, Sort::Partie(Some(30)))]),
    )?;
    assert_eq!(fils(&app, FLUX)?, ["1/recu", "1/avril", "1/mars"]);
    assert_eq!(fils(&app, RECEPTION)?, ["1/fil"]);
    assert_eq!(epinglees(&app)?, [(30, FLUX.to_owned())]);
    Ok(())
}
