use super::{super::tests::messagerie, *};
use crate::{
    admin::{for_domain, login_mailbox},
    sync::{anonaddy::Relais, messages},
    test_support::{BOITES_DE_TEST, TestApp},
};
use async_imap::imap_proto::Response;

const DE: &str = "relais@transfert.test";
const MARQUE: &str = "Feedback-ID: F:42:anonaddy\r\n";

fn transfert(uid: u32, alias: &str, origine: &str) -> String {
    let champs = format!("{MARQUE}X-AnonAddy-Original-Sender: {origine}\r\n\r\n");
    let de = r#"(("Nom 'nom at autre.test'" NIL "relais" "TRANSFERT.TEST"))"#;
    format!(
        "* 1 FETCH (UID {uid} ENVELOPE (NIL \"Lettre\" {de} NIL NIL ((NIL NIL \"{alias}\" \"alias.test\")) NIL NIL NIL NIL) FLAGS () INTERNALDATE \" 1-Jan-2025 00:00:00 +0000\" RFC822.SIZE 6543 BODYSTRUCTURE (\"TEXT\" \"PLAIN\" NIL NIL NIL \"7BIT\" 6000 300) BODY[HEADER.FIELDS (X-ANONADDY-ORIGINAL-SENDER FEEDBACK-ID)] {{{}}}\r\n{champs})\r\n",
        champs.len()
    )
}

fn lettre(brut: &str, relais: &Relais) -> header::Header {
    let (_, Response::Fetch(_, attrs)) = Response::parse(brut.as_bytes()).unwrap() else {
        panic!("Réponse FETCH attendue")
    };
    header::parse(&attrs, relais).unwrap().unwrap()
}

#[test]
fn ni_le_nom_ni_un_champ_forge_ne_donnent_la_confiance_du_relais() -> Result<(), Error> {
    let source = transfert(35, "boutique", "Amie+info@COURRIER.TEST");
    let relais = Relais::lire(" relais@TRANSFERT.TEST, relais@transfert.test, autre@relais.test ")?;
    assert_eq!(relais.adresses(), [DE, "autre@relais.test"]);
    assert!(Relais::lire("domaine.test").is_err());
    let de = |s: &str, r: &Relais| lettre(s, r).sender.unwrap().address;
    assert_eq!(de(&source, &relais), "Amie+info@courrier.test");
    assert_eq!(de(&source, &Relais::lire("")?), DE);
    assert_eq!(
        de(&source.replace("\"relais\"", "\"tiers\""), &relais),
        "tiers@transfert.test"
    );
    let adresse = r#"("Nom 'nom at autre.test'" NIL "relais" "TRANSFERT.TEST")"#;
    let plusieurs = source.replace(adresse, &format!("{adresse}(NIL NIL \"a\" \"b.test\")"));
    let sans_de = source.replace(&format!("({adresse}) NIL"), &format!("NIL ({adresse})"));
    assert!(!lettre(&plusieurs, &relais).repondable);
    assert!(!lettre(&sans_de, &relais).repondable);
    assert_eq!(de(&plusieurs, &relais), DE);
    assert_eq!(de(&sans_de, &relais), DE);
    Ok(())
}

#[test]
fn ignore_les_notifications_les_doublons_et_les_adresses_ambigues() -> Result<(), Error> {
    let relais = Relais::lire(DE)?;
    for valeur in [
        "",
        "nom",
        "A <a@b.test>",
        "a@b.test,b@c.test",
        DE,
        "a@b.test\r\nx-anonaddy-original-sender: b@c.test",
        "a@b.test\r\nFeedback-ID: F:42:anonaddy",
    ] {
        assert_eq!(
            lettre(&transfert(36, "a", valeur), &relais)
                .sender
                .unwrap()
                .address,
            DE
        );
    }
    let auteur = "X-AnonAddy-Original-Sender: a@b.test\r\n";
    for marque in [
        "",
        "R:42:anonaddy",
        "F::anonaddy",
        "F:42:43:anonaddy",
        "F:42:autre",
    ] {
        let champs = format!("Feedback-ID: {marque}\r\n{auteur}\r\n");
        let message = mail_parser::MessageParser::new()
            .parse_headers(&champs)
            .unwrap();
        assert_eq!(relais.auteur(DE, message.headers()), None);
    }
    Ok(())
}

fn destinations(db: &Connection, compte: i64) -> rusqlite::Result<String> {
    db.query_row(
        "SELECT group_concat(coalesce(destination,screening_state,'-'),',' ORDER BY uid)
         FROM routed_messages WHERE account_id=?1 AND folder_id IN (1,3)",
        [compte],
        |r| r.get(0),
    )
}

#[test]
fn les_alias_partagent_la_decision_par_auteur_dans_une_seule_boite() -> Result<(), Error> {
    let app = TestApp::new()?;
    let mut db = app.db.writer()?;
    db.execute_batch(BOITES_DE_TEST)?;
    db.execute(
        "INSERT INTO sender_decisions(account_id,address,state) VALUES(1,?1,'accepte')",
        [DE],
    )?;
    let relais = Relais::lire(DE)?;
    let alice = messages::mailboxes(&db, 1)?.remove(0);
    let bob = messages::mailboxes(&db, 2)?.remove(0);
    let lettre_de = |uid, alias, auteur| lettre(&transfert(uid, alias, auteur), &relais);
    messages::save_batch(
        &mut db,
        &alice,
        &[
            lettre_de(9, "a", "un@exemple.test"),
            lettre_de(10, "a", "un@exemple.test"),
            lettre_de(11, "b", "un@exemple.test"),
            lettre_de(12, "a", "deux@exemple.test"),
        ],
    )?;
    assert_eq!(
        destinations(&db, 1)?,
        "reception,en_attente,en_attente,en_attente"
    );
    assert_eq!(messages::pending(&db, 1)?.len(), 2);
    db.execute(
        "UPDATE sender_decisions SET state='accepte',destination='flux'
         WHERE account_id=1 AND address='un@exemple.test'",
        [],
    )?;
    messages::save_batch(&mut db, &alice, &[lettre_de(13, "c", "un@exemple.test")])?;
    messages::save_batch(&mut db, &bob, &[lettre_de(10, "a", "un@exemple.test")])?;
    assert_eq!(destinations(&db, 1)?, "flux,flux,flux,en_attente,flux");
    assert_eq!(destinations(&db, 2)?, "en_attente");
    db.execute(
        "UPDATE sender_decisions SET state='refuse' WHERE account_id=1 AND address='deux@exemple.test'",
        [],
    )?;
    messages::save_batch(&mut db, &alice, &[lettre_de(14, "c", "deux@exemple.test")])?;
    assert_eq!(destinations(&db, 1)?, "flux,flux,flux,refuse,flux,refuse");
    let alias: String = db.query_row(
        "SELECT json_extract(recipients,'$.to[0].address') FROM messages WHERE folder_id=1 AND uid=11",
        [],
        |r| r.get(0),
    )?;
    assert_eq!(alias, "b@alias.test");
    Ok(())
}

#[tokio::test]
async fn reprend_en_un_lot_les_lettres_du_relais_deja_indexees() -> Result<(), Error> {
    let (port, mut commandes) = messagerie(|commande| {
        if !commande.starts_with("UID FETCH") {
            return String::new();
        }
        if commande.contains("BODY.PEEK[1]") {
            return "* 1 FETCH (UID 13 BODY[1] {7}\r\nApercu.)\r\n".into();
        }
        [
            (1, "avant"),
            (9, "connue"),
            (10, "nouvelle"),
            (11, "placee"),
            (12, "connue"),
            (13, "horslot"),
        ]
        .into_iter()
        .map(|(uid, nom)| transfert(uid, "a", &format!("{nom}@exemple.test")))
        .collect()
    })
    .await;
    let app = TestApp::new()?;
    let mut context = Context::banc(app.db.clone());
    context.relais = Relais::lire(DE)?;
    let boites = {
        let mut db = app.db.writer()?;
        db.execute_batch(BOITES_DE_TEST)?;
        db.execute(
            "UPDATE server_profiles SET imap_port=?1,domains='[\"recette.test\"]'",
            [port],
        )?;
        db.execute_batch("UPDATE folders SET uidnext=13;
            INSERT INTO sender_decisions(account_id,address,state,destination)
            VALUES(1,'relais@transfert.test','accepte','reception'),(1,'connue@exemple.test','accepte','flux');")?;
        let boites = messages::mailboxes(&db, 1)?;
        let lettres: Vec<_> = [1, 9, 10, 11, 12, 13]
            .into_iter()
            .map(|uid| {
                lettre(
                    &transfert(uid, "a", "ancien@exemple.test"),
                    &Relais::default(),
                )
            })
            .collect();
        for b in &boites {
            messages::save_batch(&mut db, b, &lettres)?;
        }
        db.execute("UPDATE messages SET placed=1 WHERE uid=11", [])?;
        assert_eq!(
            destinations(&db, 1)?,
            "reception,reception,reception,reception,reception,reception"
        );
        boites
    };
    let profil = for_domain(&*app.db.reader()?, "recette.test")?
        .unwrap()
        .profile;
    let mut session = login_mailbox(&profil, "alice@recette.test", "secret")
        .await
        .map_err(|_| "Connexion refusée.")?;
    // Au passage suivant, les lettres traitées ont quitté l’index du relais.
    for b in boites.iter().chain(&boites) {
        rattraper(&context, &mut session, b).await?;
    }
    assert_eq!(
        commandes.try_recv()?.as_str(),
        "UID FETCH 1,9,10,11,12 (UID ENVELOPE BODY.PEEK[HEADER.FIELDS (X-ANONADDY-ORIGINAL-SENDER FEEDBACK-ID)])"
    );
    assert!(commandes.try_recv().is_err());
    // Les nouveaux messages empruntent le FETCH habituel, sans seconde lecture des champs.
    let nouveaux = super::super::fetch(&mut session, &[13], false, &context.relais, false).await?;
    assert_eq!(
        commandes.try_recv()?.as_str(),
        "UID FETCH 13 (UID ENVELOPE FLAGS INTERNALDATE RFC822.SIZE BODYSTRUCTURE BODY.PEEK[HEADER.FIELDS (REFERENCES X-ANONADDY-ORIGINAL-SENDER FEEDBACK-ID)])"
    );
    assert_eq!(nouveaux.len(), 1);
    assert_eq!(
        commandes.try_recv()?,
        "UID FETCH 13 (UID BODY.PEEK[1]<0.4096>)"
    );
    assert!(commandes.try_recv().is_err());
    assert_eq!(nouveaux[0].snippet, "Apercu.");
    assert_eq!(
        nouveaux[0].sender.as_ref().unwrap().address,
        "horslot@exemple.test"
    );
    let db = app.db.reader()?;
    assert_eq!(
        destinations(&db, 1)?,
        "reception,flux,en_attente,reception,flux,reception"
    );
    let attente: String =
        db.query_row("SELECT item FROM list_threads WHERE scope='tri'", [], |r| {
            r.get(0)
        })?;
    assert_eq!(attente, "nouvelle@exemple.test");
    assert_eq!(
        db.query_row("SELECT count(*) FROM sender_decisions", [], |r| r
            .get::<_, i64>(0))?,
        3
    );
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM messages WHERE sender_address=?1 AND flags='[]'",
            [DE],
            |r| r.get::<_, i64>(0)
        )?,
        7
    );
    Ok(())
}

#[test]
fn pas_de_reponse_au_relais_meme_sans_son_identifiant() -> Result<(), Error> {
    let relais = Relais::lire(DE)?;
    let champs = format!("Return-Path: <{DE}>\r\n");
    let brut = transfert(45, "alias", "amie@recette.test");
    let longueur = format!("{MARQUE}X-AnonAddy-Original-Sender: amie@recette.test\r\n\r\n").len();
    let brut = brut.replace(MARQUE, &champs).replace(
        &format!("{{{longueur}}}"),
        &format!("{{{}}}", longueur - MARQUE.len() + champs.len()),
    );
    assert!(lettre(&brut, &Relais::default()).repondable);
    assert!(!lettre(&brut, &relais).repondable);
    let collecte = relais.champs(true);
    assert_eq!(collecte.matches("FEEDBACK-ID").count(), 1);
    assert!(collecte.contains("RETURN-PATH"));
    assert!(collecte.contains("X-ANONADDY-ORIGINAL-SENDER"));
    assert!(!relais.champs(false).contains("RETURN-PATH"));
    Ok(())
}
