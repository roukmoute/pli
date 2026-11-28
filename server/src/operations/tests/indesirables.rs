use serde_json::Value;

use super::{
    A, ALICE, ATELIER, B, INBOX,
    archivage::{arrivee, classeur, deplacees, fils},
    connue,
    corbeille::{DOSSIERS, corbeille_pleine, origines, total},
    demande, enregistrer, resultats,
};
use crate::{
    Error,
    operations::stockage::{Action, Genre, Sort, conclure, prochain},
    test_support::TestApp,
};

const INDESIRABLES: i64 = 6;
const RECEPTION: &str = "reception";
const RECLAMES: &str = "dossier/6";
const FAVORIS: &str = "favoris";

fn decisions(app: &TestApp) -> Result<i64, Error> {
    Ok(app
        .db
        .reader()?
        .query_row("SELECT count(*) FROM sender_decisions", [], |r| r.get(0))?)
}

#[test]
fn deplacer_vers_les_indesirables_suit_les_deux_compteurs_sans_rien_decider_au_tri()
-> Result<(), Error> {
    let app = classeur()?;
    let ranger =
        |id, cibles: &[&str]| demande(id, Genre::VersIndesirables, Some(RECEPTION), cibles);
    // Sans dossier d’indésirables annoncé par la messagerie, rien n’est enregistré.
    assert_eq!(
        enregistrer(&app, ALICE, &ranger(A, &["1/c"]))?,
        "Indesirables"
    );
    assert_eq!(connue(&app, ALICE, A)?, Value::Null);
    app.db.writer()?.execute_batch(DOSSIERS)?;
    app.db.writer()?.execute(
        "UPDATE messages SET sender_address='reclame@recette.test' WHERE uid=5",
        [],
    )?;
    assert_eq!(total(&app, RECEPTION)?, 3);

    let operation = enregistrer(&app, ALICE, &ranger(A, &["1/c", "1/fil"]))?;
    assert_eq!(operation["type"], "vers_indesirables");
    assert_eq!(operation["etat"], "en_attente");
    // Les fils quittent Réception dès l’enregistrement.
    assert_eq!(fils(&app, RECEPTION)?, ["1/a"]);
    assert_eq!(total(&app, RECEPTION)?, 1);
    let lot = prochain(&app.db, ALICE)?.unwrap();
    assert!(matches!(lot.action, Action::Deplacement(_)));
    assert_eq!(arrivee(&lot), Some("Spam"));
    assert_eq!(lot.uids, [3, 4, 5]);
    let depot = deplacees(
        3,
        &[
            (3, Sort::Partie(Some(11))),
            (4, Sort::Partie(Some(12))),
            (5, Sort::Partie(Some(13))),
        ],
    );
    conclure(&app.db, ALICE, &lot, &depot)?;
    let close = connue(&app, ALICE, A)?;
    assert_eq!(close["etat"], "confirmee");
    assert_eq!(
        resultats(&close),
        [("1/c", "confirme"), ("1/fil", "confirme")]
    );
    // Réception a perdu deux fils, les Indésirables en ont gagné deux.
    assert_eq!(total(&app, RECEPTION)?, 1);
    assert_eq!(total(&app, RECLAMES)?, 2);
    assert_eq!(fils(&app, RECLAMES)?, ["1/c", "1/fil"]);
    // Chaque lettre retient le dossier d’où elle vient.
    assert_eq!(
        origines(&app, INDESIRABLES)?,
        [(11, Some(INBOX)), (12, Some(INBOX)), (13, Some(INBOX))]
    );
    // Le tri n’a reçu aucune décision : l’expéditeur reste libre d’écrire.
    assert_eq!(decisions(&app)?, 0);
    Ok(())
}

#[test]
fn sortir_des_indesirables_ramene_chaque_lettre_a_son_origine_ou_en_reception() -> Result<(), Error>
{
    let app = corbeille_pleine()?;
    app.db.writer()?.execute_batch(
        "INSERT INTO messages(account_id,folder_id,uidvalidity,uid,thread_id,subject,
             received_at,recipients,flags,size,has_attachments,snippet,origin_folder) VALUES
             (1,6,3,32,'1/w','Venue d’Atelier',204,'{}','[]',5,0,'',2),
             (1,6,3,33,'1/v','Arrivée en indésirable',205,'{}','[]',5,0,'',NULL);",
    )?;
    assert_eq!(total(&app, RECLAMES)?, 3);
    assert_eq!(total(&app, RECEPTION)?, 3);

    // Une lettre de la Corbeille ne sort pas des Indésirables.
    let jetee = demande(A, Genre::SortirDesIndesirables, None, &["5-9-21", "6-3-31"]);
    let operation = enregistrer(&app, ALICE, &jetee)?;
    assert_eq!(operation["type"], "sortir_des_indesirables");
    assert_eq!(
        resultats(&operation),
        [("5-9-21", "absent"), ("6-3-31", "en_attente")]
    );
    let lot = prochain(&app.db, ALICE)?.unwrap();
    assert_eq!(lot.chemin.as_deref(), Some("Spam"));
    assert_eq!(arrivee(&lot), Some("INBOX"));
    assert_eq!(lot.uids, [31]);
    conclure(
        &app.db,
        ALICE,
        &lot,
        &deplacees(1, &[(31, Sort::Partie(Some(40)))]),
    )?;

    // Sans origine connue, la lettre rejoint la boîte de réception.
    let sortie = demande(
        B,
        Genre::SortirDesIndesirables,
        Some(RECLAMES),
        &["1/w", "1/v"],
    );
    let operation = enregistrer(&app, ALICE, &sortie)?;
    assert_eq!(operation["etat"], "en_attente");
    // Les fils quittent les Indésirables dès l’enregistrement.
    assert_eq!(total(&app, RECLAMES)?, 0);
    let lot = prochain(&app.db, ALICE)?.unwrap();
    assert_eq!(arrivee(&lot), Some("INBOX"));
    assert_eq!(lot.uids, [33]);
    conclure(
        &app.db,
        ALICE,
        &lot,
        &deplacees(1, &[(33, Sort::Partie(Some(41)))]),
    )?;
    let lot = prochain(&app.db, ALICE)?.unwrap();
    assert_eq!(arrivee(&lot), Some("Atelier"));
    assert_eq!(lot.uids, [32]);
    conclure(
        &app.db,
        ALICE,
        &lot,
        &deplacees(1, &[(32, Sort::Partie(Some(9)))]),
    )?;
    assert_eq!(connue(&app, ALICE, B)?["etat"], "confirmee");

    // Les deux compteurs suivent, et les lettres revenues se lisent sans repasser par le tri.
    assert_eq!(total(&app, RECLAMES)?, 0);
    assert_eq!(total(&app, RECEPTION)?, 5);
    assert_eq!(
        fils(&app, RECEPTION)?,
        ["1/v", "1/z", "1/a", "1/c", "1/fil"]
    );
    assert_eq!(fils(&app, "dossier/2")?, ["1/w", "1/fil"]);
    // Rangées hors de la Corbeille et des Indésirables, elles n’ont plus d’origine à retenir.
    assert_eq!(origines(&app, INBOX)?[4..], [(40, None), (41, None)]);
    assert_eq!(origines(&app, ATELIER)?, [(7, None), (9, None)]);
    Ok(())
}

#[test]
fn une_operation_lancee_des_favoris_ne_vise_que_les_lettres_etoilees_du_fil() -> Result<(), Error> {
    let app = classeur()?;
    app.db.writer()?.execute(
        "UPDATE messages SET flags='[\"\\\\Flagged\"]' WHERE account_id=1 AND uid IN (3,7)",
        [],
    )?;
    assert_eq!(fils(&app, FAVORIS)?, ["1/fil"]);
    // Le fil C n’a aucune étoile : il n’est pas dans cette vue.
    let retirer = demande(A, Genre::SansEtoile, Some(FAVORIS), &["1/fil", "1/c"]);
    let operation = enregistrer(&app, ALICE, &retirer)?;
    assert_eq!(
        resultats(&operation),
        [("1/fil", "en_attente"), ("1/c", "absent")]
    );
    // Le fil quitte les Favoris dès l’enregistrement.
    assert!(fils(&app, FAVORIS)?.is_empty());
    // La lettre 4, sans étoile, n’est pas visée.
    let lot = prochain(&app.db, ALICE)?.unwrap();
    assert_eq!(
        (lot.chemin.as_deref(), &lot.uids[..]),
        (Some("INBOX"), &[3][..])
    );
    conclure(&app.db, ALICE, &lot, &super::confirmes(&[3]))?;
    let lot = prochain(&app.db, ALICE)?.unwrap();
    assert_eq!(
        (lot.chemin.as_deref(), &lot.uids[..]),
        (Some("Atelier"), &[7][..])
    );
    Ok(())
}
