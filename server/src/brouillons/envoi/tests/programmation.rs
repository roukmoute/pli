//! Envois programmés, délai d’annulation et annulation avant la soumission.

use super::*;
use crate::brouillons::stockage;
use include_dir::{Dir, include_dir};
use rusqlite::Connection;
use rusqlite_migration::Migrations;
use std::{sync::Barrier, thread};

static MIGRATIONS: Dir<'_> = include_dir!("$CARGO_MANIFEST_DIR/migrations");

fn horloge(app: &TestApp) -> Result<i64, Error> {
    Ok(app
        .db
        .reader()?
        .query_row("SELECT unixepoch()", [], |r| r.get(0))?)
}

fn programme(op: &str, echeance: i64) -> Demande {
    Demande {
        echeance: Some(echeance),
        fuseau: Some("Europe/Paris".into()),
        ..demande(op)
    }
}

fn inscrire(app: &TestApp, d: &Demande) -> Result<Issue, Error> {
    file::inscrire(&app.db, COMPTE_ALICE, A, ALICE, d, None)
}

fn message_id(app: &TestApp) -> Result<String, Error> {
    Ok(app
        .db
        .reader()?
        .query_row("SELECT message_id FROM outbox", [], |r| r.get(0))?)
}

#[test]
fn une_echeance_vient_avec_un_fuseau_iana() {
    let avec = |echeance: Option<i64>, fuseau: Option<&str>| Demande {
        echeance,
        fuseau: fuseau.map(Into::into),
        ..demande(OP)
    };
    // La date elle-même n’importe pas ici : seule compte la paire échéance et fuseau.
    let date = Some(1_900_000_000);
    for (lisible, d) in [
        (true, avec(None, None)),
        (true, avec(date, Some("Europe/Paris"))),
        (true, avec(date, Some("America/Argentina/Buenos_Aires"))),
        (true, avec(date, Some("Etc/GMT+5"))),
        (true, avec(date, Some("Etc/GMT-14"))),
        (true, avec(date, Some(&"a".repeat(64)))),
        (false, avec(date, None)),
        (false, avec(None, Some("Europe/Paris"))),
        (false, avec(date, Some(""))),
        (false, avec(date, Some(&"a".repeat(65)))),
        (false, avec(date, Some("Europe/Paris\n"))),
        (false, avec(date, Some("Europe Paris"))),
        (false, avec(date, Some("Europe/Pâris"))),
    ] {
        assert_eq!(d.programmation_lisible(), lisible, "{:?}", d.fuseau);
    }
}

#[test]
fn un_envoi_programme_garde_son_echeance_apres_redemarrage_puis_part_a_l_heure() -> Result<(), Error>
{
    let app = banc()?;
    let echeance = horloge(&app)? + 3600;
    let programme = recu(inscrire(&app, &programme(OP, echeance))?);
    assert_eq!(
        (
            programme.etat.as_str(),
            programme.echeance,
            programme.fuseau.as_deref(),
            programme.prochain_essai
        ),
        ("en_attente", Some(echeance), Some("Europe/Paris"), None)
    );
    assert!(prochain(&app.db, COMPTE_ALICE)?.is_none());
    assert!(!tentative(&app.db, COMPTE_ALICE, OP)?);
    // Le redémarrage reprend le compte, qui attend l’échéance gardée.
    let app = app.reopen()?;
    assert_eq!(reprendre(&app.db)?, [COMPTE_ALICE]);
    let relu = file::lire(&*app.db.reader()?, COMPTE_ALICE, OP)?.unwrap();
    assert_eq!(
        (relu.etat.as_str(), relu.echeance, relu.fuseau.as_deref()),
        ("en_attente", Some(echeance), Some("Europe/Paris"))
    );
    assert!(prochaine_echeance(&app.db, COMPTE_ALICE)?.is_some_and(|s| (3590..=3600).contains(&s)));
    assert!(prochain(&app.db, COMPTE_ALICE)?.is_none());
    // L’heure venue, la file le soumet.
    app.db
        .writer()?
        .execute_batch("UPDATE outbox SET next_attempt=unixepoch()")?;
    assert_eq!(prochain(&app.db, COMPTE_ALICE)?.unwrap().id, OP);
    assert!(tentative(&app.db, COMPTE_ALICE, OP)?);
    Ok(())
}

#[test]
fn une_echeance_passee_ou_au_dela_d_un_an_est_refusee() -> Result<(), Error> {
    let app = banc()?;
    let maintenant = horloge(&app)?;
    for echeance in [maintenant - 60, maintenant, maintenant + 367 * 86_400] {
        refus(
            inscrire(&app, &programme(OP, echeance))?,
            Obstacle::Echeance,
        );
    }
    assert!(
        app.db
            .reader()?
            .query_row("SELECT NOT EXISTS(SELECT 1 FROM outbox)", [], |r| r
                .get::<_, bool>(0))?
    );
    let lointaine = maintenant + 366 * 86_400 - 60;
    assert_eq!(
        recu(inscrire(&app, &programme(OP, lointaine))?).echeance,
        Some(lointaine)
    );
    Ok(())
}

#[test]
fn le_delai_d_annulation_retient_un_envoi_immediat_et_non_un_envoi_programme() -> Result<(), Error>
{
    let app = banc()?;
    app.db.writer()?.execute_batch(
        "INSERT OR REPLACE INTO compose_preferences(account_id,format,send_shortcut,undo_delay)
         VALUES(1,'html',0,10),(2,'html',0,0)",
    )?;
    let maintenant = horloge(&app)?;
    let immediat = recu(inscrire(&app, &demande(OP))?);
    let echeance = immediat.echeance.unwrap();
    assert!((maintenant + 10..=maintenant + 11).contains(&echeance));
    assert_eq!(immediat.fuseau, None);
    assert!(prochain(&app.db, COMPTE_ALICE)?.is_none());
    assert!(!tentative(&app.db, COMPTE_ALICE, OP)?);
    assert!(prochaine_echeance(&app.db, COMPTE_ALICE)?.is_some_and(|s| (9..=11).contains(&s)));
    // Sans délai, l’envoi de Bob est dû tout de suite.
    let bob = recu(file::inscrire(
        &app.db,
        COMPTE_BOB,
        A,
        BOB,
        &demande(OP),
        None,
    )?);
    assert_eq!((bob.echeance, bob.fuseau), (None, None));
    assert_eq!(prochain(&app.db, COMPTE_BOB)?.unwrap().id, OP);
    assert_eq!(prochaine_echeance(&app.db, COMPTE_BOB)?, None);
    // Un envoi programmé part à son échéance, sans délai en plus.
    let programme = recu(file::inscrire(
        &app.db,
        COMPTE_ALICE,
        B,
        ALICE,
        &programme(AUTRE, maintenant + 600),
        None,
    )?);
    assert_eq!(programme.echeance, Some(maintenant + 600));
    Ok(())
}

#[test]
fn une_annulation_rend_le_brouillon_intact_et_une_nouvelle_demande_le_relance() -> Result<(), Error>
{
    let app = banc()?;
    let echeance = horloge(&app)? + 3600;
    recu(inscrire(&app, &programme(OP, echeance))?);
    let avant = message_id(&app)?;
    let annule = file::annuler(&app.db, COMPTE_ALICE, OP)?.unwrap();
    assert_eq!(
        (
            annule.etat.as_str(),
            annule.echeance,
            annule.fuseau.as_deref()
        ),
        ("annule", None, Some("Europe/Paris"))
    );
    // Répétée, l’annulation rend le même reçu. Un autre compte n’y a pas accès.
    assert_eq!(
        file::annuler(&app.db, COMPTE_ALICE, OP)?.unwrap().etat,
        "annule"
    );
    assert!(file::annuler(&app.db, COMPTE_BOB, OP)?.is_none());
    assert!(file::annuler(&app.db, COMPTE_ALICE, "inconnu")?.is_none());
    assert!(!tentative(&app.db, COMPTE_ALICE, OP)?);
    assert!(prochain(&app.db, COMPTE_ALICE)?.is_none());
    assert_eq!(prochaine_echeance(&app.db, COMPTE_ALICE)?, None);
    assert_eq!(reprendre(&app.db)?, Vec::<i64>::new());
    let brouillon = stockage::lire(&*app.db.reader()?, COMPTE_ALICE, A)?.unwrap();
    assert_eq!((brouillon.version, brouillon.objet.as_str()), (1, "Objet"));
    // Une nouvelle demande relance l’envoi annulé, sous le même Message-ID, avec sa propre
    // échéance : immédiate, cette fois.
    let relance = recu(inscrire(&app, &demande(AUTRE))?);
    assert_eq!(
        (
            relance.id.as_str(),
            relance.etat.as_str(),
            relance.echeance,
            relance.fuseau
        ),
        (OP, "en_attente", None, None)
    );
    let t = prochain(&app.db, COMPTE_ALICE)?.unwrap();
    assert_eq!((t.id.as_str(), t.message_id), (OP, avant));
    // Partie vers le relais, la lettre ne s’annule plus : le reçu garde l’état réel.
    assert!(tentative(&app.db, COMPTE_ALICE, OP)?);
    assert_eq!(
        file::annuler(&app.db, COMPTE_ALICE, AUTRE)?.unwrap().etat,
        "tentative"
    );
    Ok(())
}

#[test]
fn une_relance_programmee_reprend_l_echeance_de_sa_demande() -> Result<(), Error> {
    let app = banc()?;
    let maintenant = horloge(&app)?;
    recu(inscrire(&app, &demande(OP))?);
    file::annuler(&app.db, COMPTE_ALICE, OP)?;
    let relance = recu(inscrire(&app, &programme(AUTRE, maintenant + 900))?);
    assert_eq!(
        (relance.etat.as_str(), relance.echeance),
        ("en_attente", Some(maintenant + 900))
    );
    assert!(prochain(&app.db, COMPTE_ALICE)?.is_none());
    Ok(())
}

#[test]
fn la_course_entre_annulation_et_depart_n_a_jamais_deux_gagnants() -> Result<(), Error> {
    let app = banc()?;
    let mut gagnants = [0; 2];
    for tour in 0..200 {
        let op = format!("0190a1b2-0000-7000-8000-{tour:012}");
        recu(inscrire(&app, &demande(&op))?);
        let signal = Barrier::new(2);
        let (parti, recu) = thread::scope(|s| {
            let partir = s.spawn(|| {
                signal.wait();
                tentative(&app.db, COMPTE_ALICE, &op).map_err(|e| e.to_string())
            });
            let annuler = s.spawn(|| {
                signal.wait();
                file::annuler(&app.db, COMPTE_ALICE, &op).map_err(|e| e.to_string())
            });
            (partir.join().unwrap(), annuler.join().unwrap())
        });
        let parti = parti?;
        let etat = recu?.unwrap().etat;
        // Le reçu dit le seul gagnant : la tentative, qui part vers le relais, ou l’annulation.
        assert_eq!(
            etat,
            if parti { "tentative" } else { "annule" },
            "tour {tour}"
        );
        gagnants[usize::from(parti)] += 1;
        app.db.writer()?.execute_batch("DELETE FROM outbox")?;
    }
    assert_eq!(gagnants.iter().sum::<i32>(), 200);
    Ok(())
}

#[test]
fn la_migration_garde_les_envois_leurs_demandes_et_la_sortie_de_pile() -> Result<(), Error> {
    let dossier = tempfile::tempdir()?;
    let mut db = Connection::open(dossier.path().join("webmail.db"))?;
    db.pragma_update(None, "foreign_keys", true)?;
    let migrations = Migrations::from_directory(&MIGRATIONS)?;
    let mut noms: Vec<String> = MIGRATIONS
        .dirs()
        .map(|d| d.path().to_string_lossy().into_owned())
        .collect();
    noms.sort();
    let avant = noms
        .iter()
        .position(|n| n.ends_with("-envois-programmes"))
        .unwrap();
    migrations.to_version(&mut db, avant)?;
    db.execute_batch(BOITES_DE_TEST)?;
    // L’envoi refusé est inscrit le premier : la liste, du plus récent au plus ancien, suit
    // l’ordre d’inscription et non celui des identifiants.
    db.execute_batch(
        "INSERT INTO outbox(account_id,id,draft_id,draft_version,message_id,state,sender,
            recipients,blind_header,mime,attachments,failure,subject,created_at)
         VALUES(1,'b','d2',1,'b@recette.test','refuse','alice@recette.test','[]',x'',NULL,'[]',
            'destinataire','Refusé',100);
         INSERT INTO outbox(account_id,id,draft_id,draft_version,message_id,state,sender,
            recipients,blind_header,mime,attachments,next_attempt,subject,created_at,release_thread)
         VALUES(1,'a','d1',1,'a@recette.test','en_attente','alice@recette.test','[]',x'',x'61','[]',
            0,'Attente',200,'1/fil');
         INSERT INTO send_requests VALUES(1,'op-a','a'),(1,'op-b','b');
         INSERT INTO thread_marks VALUES(1,'1/fil','repondre_plus_tard');",
    )?;
    migrations.to_latest(&mut db)?;
    let liste = file::liste(&db, COMPTE_ALICE)?;
    assert_eq!(
        liste
            .iter()
            .map(|e| (
                e.recu.id.as_str(),
                e.recu.etat.as_str(),
                e.brouillon.as_str()
            ))
            .collect::<Vec<_>>(),
        [("a", "en_attente", "d1"), ("b", "refuse", "d2")]
    );
    assert_eq!(
        file::lire(&db, COMPTE_ALICE, "op-b")?
            .unwrap()
            .echec
            .as_deref(),
        Some("destinataire")
    );
    // Les demandes désignent toujours leur envoi, que l’annulation suit.
    db.execute(
        "UPDATE outbox SET state='annule',cancelled_at=1 WHERE id=(
           SELECT send_id FROM send_requests WHERE operation='op-a')",
        [],
    )?;
    assert_eq!(
        file::lire(&db, COMPTE_ALICE, "op-a")?.unwrap().etat,
        "annule"
    );
    // La sortie de pile suit toujours l’acceptation.
    db.execute_batch("UPDATE outbox SET state='accepte',cancelled_at=NULL WHERE id='a'")?;
    assert!(
        db.query_row("SELECT NOT EXISTS(SELECT 1 FROM thread_marks)", [], |r| {
            r.get::<_, bool>(0)
        })?
    );
    // Un envoi annulé porte son heure d’annulation, et une échéance son fuseau.
    for incoherent in [
        "UPDATE outbox SET state='annule' WHERE id='b'",
        "UPDATE outbox SET cancelled_at=1 WHERE id='b'",
        "UPDATE outbox SET scheduled_at=1 WHERE id='b'",
        "UPDATE outbox SET time_zone='UTC' WHERE id='b'",
    ] {
        assert!(db.execute_batch(incoherent).is_err(), "{incoherent}");
    }
    Ok(())
}

#[test]
fn sans_reglage_un_envoi_immediat_attend_le_delai_d_annulation_par_defaut() -> Result<(), Error> {
    let app = banc()?;
    app.db.writer()?.execute(
        "DELETE FROM compose_preferences WHERE account_id=?1",
        [COMPTE_ALICE],
    )?;
    let maintenant = horloge(&app)?;
    let echeance = recu(inscrire(&app, &demande(OP))?).echeance.unwrap();
    assert!((maintenant + 10..=maintenant + 11).contains(&echeance));
    assert!(!tentative(&app.db, COMPTE_ALICE, OP)?);
    Ok(())
}
