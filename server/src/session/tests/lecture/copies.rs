//! Une copie, ou un déplacement sans MOVE, coupé après l’envoi de sa commande ne se refait
//! pas : la reprise cherche d’abord, par Message-ID, les copies que la messagerie a déjà
//! faites, au-delà du prochain UID que le webmail connaissait à la première commande.

use tokio::{sync::mpsc, task::JoinHandle, time::timeout};

use super::{
    archivage::{LETTRES, RECEPTION, capacites, ids, presentes},
    operations::{Banc, OPERATIONS, banc, sans_autre_commande},
    *,
};

const A: &str = "0190a1b2-0000-7000-8000-0000000000d1";
const B: &str = "0190a1b2-0000-7000-8000-0000000000d2";
const ATELIER: i64 = 2;

// Réception d’Alice : deux exemplaires d’une même lettre (5 et 6), et la lettre 3 d’un autre
// fil. Le webmail connaît 7 pour prochain UID d’Atelier.
async fn boite() -> Result<(Banc, TcpListener), Error> {
    let (banc, listener) = banc().await?;
    let db = banc.app.db.writer()?;
    db.execute_batch(LETTRES)?;
    db.execute_batch(
        "UPDATE messages SET message_id='devis@recette.test' WHERE uid IN (5,6);
         UPDATE messages SET message_id='fil@recette.test' WHERE uid=3;
         UPDATE folders SET uidnext=7 WHERE id=2;",
    )?;
    drop(db);
    Ok((banc, listener))
}

// Chaque connexion reçoit son dialogue dès son arrivée : la recherche des copies s’ouvre
// pendant que le dossier de départ attend sa commande suivante.
fn messagerie_simultanee(
    listener: TcpListener,
    dialogues: Vec<Dialogue>,
) -> (JoinHandle<TcpListener>, mpsc::UnboundedReceiver<()>) {
    let (fini, suivi) = mpsc::unbounded_channel();
    let pair = tokio::spawn(async move {
        let mut echanges = Vec::new();
        for echange in dialogues {
            let socket = timeout(crate::session::tests::ATTENTE_MAX, listener.accept())
                .await
                .expect("La messagerie de test attendait une connexion.")
                .unwrap()
                .0;
            let fini = fini.clone();
            echanges.push(tokio::spawn(async move {
                dialogue(socket, echange).await;
                let _ = fini.send(());
            }));
        }
        for echange in echanges {
            timeout(crate::session::tests::ATTENTE_MAX, echange)
                .await
                .expect("La messagerie de test attendait une commande IMAP.")
                .unwrap();
        }
        listener
    });
    (pair, suivi)
}

// Ouvre Atelier, puis y cherche chaque Message-ID au-delà de l’UID 7.
fn recherche(trouvees: &[(&str, &str)]) -> Dialogue {
    let mut dialogue = login_dialog("OK bienvenue");
    dialogue.push(ok(
        "EXAMINE \"Atelier\"",
        "* OK [UIDVALIDITY 1] valable\r\n",
    ));
    for (message_id, uids) in trouvees {
        dialogue.push(ok(
            &format!("UID SEARCH UID 7:* HEADER Message-ID \"{message_id}\""),
            &format!("* SEARCH{uids}\r\n"),
        ));
    }
    dialogue
}

// La connexion se ferme sans réponse à la dernière commande.
fn coupee(commandes: Vec<(String, String)>, derniere: &str) -> Dialogue {
    let mut dialogue = selection("SELECT", 1);
    dialogue.extend(commandes);
    dialogue.push((derniere.into(), String::new()));
    dialogue
}

#[tokio::test]
async fn une_copie_coupee_apres_l_envoi_retrouve_ses_copies_sans_les_refaire() -> Result<(), Error>
{
    let (banc, listener) = boite().await?;
    let premiere = coupee(vec![presentes("5,6", " 5 6")], "UID COPY 5,6 \"Atelier\"");
    let mut reprise = selection("SELECT", 1);
    reprise.push(presentes("5,6", " 5 6"));
    // La messagerie a fait les deux copies : l’UID 4, plus ancien, n’en est pas une.
    let devis = [
        ("devis@recette.test", " 4 7 8"),
        ("devis@recette.test", " 4 7 8"),
    ];
    let (pair, mut suivi) =
        messagerie_simultanee(listener, vec![premiere, reprise, recherche(&devis)]);
    let demande = json!({"id": A, "type": "copier", "vue": "reception",
        "cibles": ["1/c", "1/a"], "destination": ATELIER});
    banc.envoyer(OPERATIONS, demande.clone()).await;
    suivi.recv().await;
    assert_eq!(banc.etat(A).await["etat"], "en_attente");
    // Atelier reçoit d’autres lettres entre-temps : la recherche part toujours de l’UID 7.
    banc.app
        .db
        .writer()?
        .execute("UPDATE folders SET uidnext=12 WHERE id=2", [])?;
    banc.envoyer(OPERATIONS, demande).await;
    assert_eq!(banc.conclue(A).await["etat"], "confirmee");
    // Chaque exemplaire garde sa propre copie, sous l’UID retrouvé.
    for (fil, copie) in [("1%2Fc", "2-1-7"), ("1%2Fa", "2-1-8")] {
        let lettres = banc.lire(&format!("/api/v1/threads/{fil}")).await;
        assert_eq!(lettres[1]["id"], copie, "{fil}");
    }
    sans_autre_commande(pair).await
}

#[tokio::test]
async fn un_deplacement_sans_move_coupe_apres_la_copie_ne_copie_que_le_reste() -> Result<(), Error>
{
    let (banc, listener) = boite().await?;
    banc.app
        .db
        .writer()?
        .execute("UPDATE messages SET message_id=NULL WHERE uid=6", [])?;
    let premiere = coupee(
        vec![presentes("3,5,6", " 3 5 6"), capacites(" UIDPLUS")],
        "UID COPY 3,5,6 \"Atelier\"",
    );
    let mut reprise = selection("SELECT", 1);
    reprise.extend([
        presentes("3,5,6", " 3 5 6"),
        capacites(" UIDPLUS"),
        // Copiée avant la coupure, la lettre 5 n’a plus qu’à quitter la Réception.
        ok("UID STORE 5 +FLAGS.SILENT (\\Deleted)", ""),
        ok("UID EXPUNGE 5", ""),
        // La lettre 3 n’a pas de copie, la 6 n’a pas de Message-ID : elles partent.
        ok(
            "UID COPY 3,6 \"Atelier\"",
            "* OK [COPYUID 1 3,6 9:10] copiées\r\n",
        ),
        ok("UID STORE 3,6 +FLAGS.SILENT (\\Deleted)", ""),
        ok("UID EXPUNGE 3,6", ""),
        presentes("3,5,6", ""),
    ]);
    let trouvees = [("fil@recette.test", ""), ("devis@recette.test", " 7")];
    let (pair, mut suivi) =
        messagerie_simultanee(listener, vec![premiere, reprise, recherche(&trouvees)]);
    let demande = json!({"id": B, "type": "deplacer", "vue": "reception",
        "cibles": ["1/fil", "1/c", "1/a"], "destination": ATELIER});
    banc.envoyer(OPERATIONS, demande.clone()).await;
    suivi.recv().await;
    assert_eq!(banc.etat(B).await["etat"], "en_attente");
    banc.envoyer(OPERATIONS, demande).await;
    assert_eq!(banc.conclue(B).await["etat"], "confirmee");
    assert!(ids(&banc.lire(RECEPTION).await["nouveaux"]).is_empty());
    for (fil, arrivee) in [
        ("1%2Ffil", "2-1-9"),
        ("1%2Fc", "2-1-7"),
        ("1%2Fa", "2-1-10"),
    ] {
        let lettres = banc.lire(&format!("/api/v1/threads/{fil}")).await;
        assert_eq!(lettres[0]["id"], arrivee, "{fil}");
    }
    sans_autre_commande(pair).await
}

#[tokio::test]
async fn une_copie_acceptee_sans_copyuid_attend_l_import_de_son_dossier() -> Result<(), Error> {
    let (banc, listener) = boite().await?;
    let mut dialogue = selection("SELECT", 1);
    dialogue.extend([
        presentes("5", " 5"),
        // Le serveur accepte la copie sans dire sous quel UID elle arrive.
        ok("UID COPY 5 \"Atelier\"", ""),
    ]);
    let (pair, _suivi) = messagerie_simultanee(listener, vec![dialogue]);
    let demande = json!({"id": A, "type": "copier", "vue": "reception",
        "cibles": ["1/c"], "destination": ATELIER});
    banc.envoyer(OPERATIONS, demande).await;
    let conclue = banc.conclue(A).await;
    assert_eq!(conclue["etat"], "confirmee");
    assert_eq!(
        conclue["resultats"],
        json!([{"id": "1/c", "etat": "confirme"}])
    );
    // Sans UID connu, la copie paraîtra avec l’import d’Atelier ; l’original reste.
    let fil = banc.lire("/api/v1/threads/1%2Fc").await;
    assert_eq!(json!([fil[0]["id"]]), json!(["1-1-5"]));
    assert_eq!(fil.as_array().map(Vec::len), Some(1));
    sans_autre_commande(pair).await
}
