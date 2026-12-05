use super::{file::Issue, *};
use crate::{
    Error,
    test_support::{BOITES_DE_TEST, TestApp},
};
use mail_parser::MessageParser;
use rusqlite::params;

const ALICE: &str = "alice@recette.test";
const BOB: &str = "bob@recette.test";
const A: &str = "0190a1b2-0000-7000-8000-000000000001";
const B: &str = "0190a1b2-0000-7000-8000-000000000002";
const OP: &str = "0190a1b2-0000-7000-8000-000000000011";
const AUTRE: &str = "0190a1b2-0000-7000-8000-000000000012";

fn banc() -> Result<TestApp, Error> {
    let app = TestApp::new()?;
    let db = app.db.writer()?;
    db.execute_batch(BOITES_DE_TEST)?;
    let destinataires = r#"{"to":[{"address":"bob@recette.test"}],"cc":[{"address":"BOB@recette.test"}],"bcc":[{"address":"discret@recette.test"}]}"#;
    for (compte, identite, id) in [(1, ALICE, A), (1, ALICE, B), (2, BOB, A)] {
        db.execute("INSERT INTO drafts(account_id,id,identity,recipients,subject,body_text,body_html,in_reply_to,reference_ids)
                    VALUES(?1,?2,?3,?4,'Objet','Texte','<p>Texte</p>','parent@recette.test','[\"ancien@recette.test\",\"parent@recette.test\"]')",
            params![compte,id,identite,destinataires])?;
    }
    drop(db);
    Ok(app)
}
fn demande(op: &str) -> Demande {
    Demande {
        operation: op.into(),
        version_attendue: 1,
        confirmer_sans_objet: false,
    }
}
fn recu(issue: Issue) -> Recu {
    match issue {
        Issue::EnFile(r) => r,
        _ => panic!("Envoi attendu"),
    }
}
fn refus(issue: Issue, attendu: Obstacle) {
    match issue {
        Issue::Refus(e) => assert_eq!(e, attendu),
        _ => panic!("Refus attendu"),
    }
}

#[test]
fn fige_les_deux_corps_les_liens_et_les_pieces_sans_transmettre_les_cci() -> Result<(), Error> {
    let app = banc()?;
    std::fs::create_dir_all(app.db.fichiers().join("1"))?;
    std::fs::write(app.db.fichiers().join("1/plan"), b"ABC")?;
    app.db.writer()?.execute("INSERT INTO draft_attachments(account_id,draft_id,id,name,media_type,size,received,location)
        VALUES(1,?1,'plan','Plan.txt','text/plain',3,3,'1/plan')",[A])?;
    let premier = recu(file::inscrire(&app.db, 1, A, ALICE, &demande(OP), None)?);
    assert_eq!(
        (premier.id.as_str(), premier.etat.as_str()),
        (OP, "en_attente")
    );
    let t = prochain(&app.db, 1)?.unwrap();
    assert_eq!(t.adresse, ALICE);
    assert_eq!(
        t.destinataires,
        ["bob@recette.test", "discret@recette.test"]
    );
    assert_eq!(t.cci, b"Bcc: <discret@recette.test>\r\n");
    let m = MessageParser::default().parse(&t.mime).unwrap();
    assert_eq!(m.message_id(), Some(t.message_id.as_str()));
    assert!(m.bcc().is_none());
    assert!(m.headers().value("X-Pli-Draft").is_none());
    assert_eq!(m.subject(), Some("Objet"));
    assert_eq!(m.body_text(0).as_deref(), Some("Texte"));
    assert_eq!(m.body_html(0).as_deref(), Some("<p>Texte</p>"));
    assert_eq!(
        m.in_reply_to().unwrap().iter().collect::<Vec<_>>(),
        ["parent@recette.test"]
    );
    assert_eq!(
        m.references().unwrap().iter().collect::<Vec<_>>(),
        ["ancien@recette.test", "parent@recette.test"]
    );
    let piece = m.root().parts().find(|p| p.is_attachment()).unwrap();
    assert_eq!(piece.attachment_name(), Some("Plan.txt"));
    assert_eq!(piece.decoded().as_ref(), b"ABC");
    Ok(())
}

#[test]
fn un_rejeu_garde_le_meme_recu_apres_classement_et_separe_les_comptes() -> Result<(), Error> {
    let app = banc()?;
    let f =
        |compte, id, adresse, op| file::inscrire(&app.db, compte, id, adresse, &demande(op), None);
    assert_eq!(recu(f(1, A, ALICE, OP)?).id, OP);
    assert_eq!(recu(f(1, A, ALICE, AUTRE)?).id, OP);
    refus(f(1, B, ALICE, AUTRE)?, Obstacle::Cle);
    assert!(file::lire(&*app.db.reader()?, 2, OP)?.is_none());
    assert_eq!(recu(f(2, A, BOB, OP)?).id, OP);
    assert_ne!(
        prochain(&app.db, 1)?.unwrap().message_id,
        prochain(&app.db, 2)?.unwrap().message_id
    );
    assert!(tentative(&app.db, 1, OP)?);
    assert!(!tentative(&app.db, 1, OP)?);
    terminer_smtp(&app.db, 1, OP, "accepte")?;
    assert!(copies_en_attente(&app.db, 1)?);
    assert!(reserver_copie(&app.db, 1, OP)?);
    assert!(!reserver_copie(&app.db, 1, OP)?);
    assert!(prochain(&app.db, 1)?.is_none());
    differer(&app.db, 1, OP)?;
    classer(&app.db, 1, OP)?;
    assert!(prochain(&app.db, 1)?.is_none());
    assert!(!copies_en_attente(&app.db, 1)?);
    assert_eq!(recu(f(1, A, ALICE, AUTRE)?).etat, "classe");
    let autre = recu(f(1, A, ALICE, B)?);
    assert_eq!(autre.id, OP);
    let conn = app.db.reader()?;
    assert_eq!(file::lire(&conn, 1, B)?.unwrap().id, OP);
    assert!(super::super::stockage::lire(&conn, 1, A)?.is_none());
    assert!(super::super::stockage::lire(&conn, 1, B)?.is_some());
    assert_eq!(file::lire(&conn, 2, OP)?.unwrap().etat, "en_attente");
    assert_eq!(
        conn.query_row(
            "SELECT count(mime) FROM outbox WHERE account_id=1",
            [],
            |r| r.get::<_, u32>(0)
        )?,
        0
    );
    Ok(())
}

#[test]
fn un_redemarrage_ne_resoumet_ni_l_envoi_accepte_ni_la_tentative_interrompue() -> Result<(), Error>
{
    let app = banc()?;
    for (id, op) in [(A, OP), (B, AUTRE)] {
        recu(file::inscrire(&app.db, 1, id, ALICE, &demande(op), None)?);
        assert!(tentative(&app.db, 1, op)?);
    }
    terminer_smtp(&app.db, 1, AUTRE, "accepte")?;
    let app = app.reopen()?;
    assert_eq!(reprendre(&app.db)?, [1]);
    let t = prochain(&app.db, 1)?.unwrap();
    assert_eq!((t.id.as_str(), t.etat.as_str()), (AUTRE, "accepte"));
    assert_eq!(
        file::lire(&*app.db.reader()?, 1, OP)?.unwrap().etat,
        "incertain"
    );
    assert!(!tentative(&app.db, 1, OP)?);
    let mut nouvelle = demande(B);
    nouvelle.version_attendue = 2;
    refus(
        file::inscrire(&app.db, 1, A, ALICE, &nouvelle, None)?,
        Obstacle::Occupe,
    );
    app.db.writer()?.execute(
        "UPDATE drafts SET version=version+1,subject='Suite' WHERE account_id=1 AND id=?1",
        [B],
    )?;
    classer(&app.db, 1, AUTRE)?;
    assert_eq!(
        super::super::stockage::lire(&*app.db.reader()?, 1, B)?
            .unwrap()
            .objet,
        "Suite"
    );
    Ok(())
}

#[test]
fn verifie_identite_destinataires_version_objet_et_disponibilite_des_pieces() -> Result<(), Error> {
    let app = banc()?;
    let f = |d: &Demande| file::inscrire(&app.db, 1, A, ALICE, d, None);
    refus(
        file::inscrire(&app.db, 1, "absent", ALICE, &demande(OP), None)?,
        Obstacle::Absent,
    );
    refus(
        file::inscrire(&app.db, 1, A, BOB, &demande(OP), None)?,
        Obstacle::Identite,
    );
    let mut d = demande(OP);
    d.version_attendue = 2;
    refus(f(&d)?, Obstacle::Version);
    d.version_attendue = 1;
    for tous in [r#"{}"#, r#"{"to":[{"address":"mal@"}]}"#] {
        app.db.writer()?.execute(
            "UPDATE drafts SET recipients=?2 WHERE account_id=1 AND id=?1",
            params![A, tous],
        )?;
        refus(f(&d)?, Obstacle::Destinataires);
    }
    app.db.writer()?.execute("UPDATE drafts SET subject=' ',recipients='{\"bcc\":[{\"address\":\"bob@recette.test\"}]}' WHERE account_id=1 AND id=?1",[A])?;
    refus(f(&d)?, Obstacle::Objet);
    d.confirmer_sans_objet = true;
    app.db.writer()?.execute("INSERT INTO draft_attachments(account_id,draft_id,id,name,media_type,size,received,location) VALUES(1,?1,'x','x','text/plain',3,2,'abc')",[A])?;
    refus(f(&d)?, Obstacle::Pieces);
    app.db
        .writer()?
        .execute("UPDATE draft_attachments SET received=size", [])?;
    refus(f(&d)?, Obstacle::Pieces);
    std::fs::create_dir_all(app.db.fichiers())?;
    std::fs::write(app.db.fichiers().join("abc"), b"x")?;
    refus(f(&d)?, Obstacle::Pieces);
    assert!(prochain(&app.db, 1)?.is_none());
    std::fs::write(app.db.fichiers().join("abc"), b"abc")?;
    assert_eq!(recu(f(&d)?).id, OP);
    Ok(())
}

const ORIGINAL: &[u8]=b"From: bob@recette.test\r\nTo: alice@recette.test\r\nSubject: Plan\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=pli\r\n\r\n--pli\r\nContent-Type: text/plain\r\n\r\nBonjour\r\n--pli\r\nContent-Type: application/octet-stream\r\nContent-Disposition: attachment; filename=plan.bin\r\nContent-Transfer-Encoding: base64\r\n\r\nAP8=\r\n--pli--\r\n";

fn transfert(genre: &str) -> Result<TestApp, Error> {
    use crate::{
        brouillons::{reponse::Genre, stockage},
        lecture::Lieu,
    };
    let app = TestApp::new()?;
    app.db.writer()?.execute_batch(BOITES_DE_TEST)?;
    stockage::preparer(
        &app.db,
        1,
        A,
        (Genre::lire(genre).unwrap(), genre),
        (
            "1-1-3",
            &Lieu {
                fil: "1/plan".into(),
                chemin: "INBOX".into(),
            },
        ),
        ORIGINAL,
    )?
    .unwrap();
    app.db.writer()?.execute_batch(
        r#"UPDATE drafts SET recipients='{"cc":[{"address":"zoe@recette.test"}]}'"#,
    )?;
    Ok(app)
}
#[test]
fn les_transferts_joignent_les_octets_decodes_ou_la_lettre_originale() -> Result<(), Error> {
    for genre in ["forward", "forward-eml"] {
        let app = transfert(genre)?;
        recu(file::inscrire(&app.db, 1, A, ALICE, &demande(OP), None)?);
        let t = prochain(&app.db, 1)?.unwrap();
        let m = MessageParser::default().parse(&t.mime).unwrap();
        assert!(m.bcc().is_none());
        assert!(t.cci.is_empty());
        let piece = m.root().parts().find(|p| p.is_attachment()).unwrap();
        if genre == "forward" {
            assert_eq!(piece.attachment_name(), Some("plan.bin"));
            assert_eq!(piece.decoded().as_ref(), [0, 255]);
        } else {
            assert_eq!(piece.attachment_name(), Some("message.eml"));
            assert_eq!(piece.decoded().as_ref(), ORIGINAL);
        }
    }
    Ok(())
}
#[test]
fn un_ancien_transfert_demande_les_pieces_a_la_bonne_boite_et_verifie_leur_contenu()
-> Result<(), Error> {
    let app = transfert("forward")?;
    app.db
        .writer()?
        .execute_batch("DELETE FROM draft_forward_sources")?;
    let inscrire = |source| file::inscrire(&app.db, 1, A, ALICE, &demande(OP), source);
    refus(inscrire(None)?, Obstacle::Pieces);
    app.db.writer()?.execute_batch("INSERT INTO messages(account_id,folder_id,uidvalidity,uid,thread_id,sender_address,subject,received_at,recipients,flags,size,has_attachments,snippet)
            VALUES(1,1,1,3,'1/plan','bob@recette.test','Plan',100,'{}','[]',20,1,'Bonjour')")?;
    match inscrire(None)? {
        Issue::Source(cle, chemin) => {
            assert_eq!((cle.dossier, cle.generation, cle.uid), (1, 1, 3));
            assert_eq!(chemin, "INBOX");
        }
        _ => panic!("Source distante attendue"),
    }
    refus(inscrire(Some(vec![]))?, Obstacle::Pieces);
    refus(
        inscrire(Some(b"Subject: Autre\r\n\r\nPas de piece".to_vec()))?,
        Obstacle::Pieces,
    );
    app.db
        .writer()?
        .execute_batch("UPDATE drafts SET forwarded=json_set(forwarded,'$[0].taille',3)")?;
    refus(inscrire(Some(ORIGINAL.to_vec()))?, Obstacle::Pieces);
    app.db.writer()?.execute_batch(
        "UPDATE drafts SET forwarded=json_set(forwarded,'$[0].taille',2,'$[0].nom',NULL)",
    )?;
    recu(inscrire(Some(ORIGINAL.to_vec()))?);
    let t = prochain(&app.db, 1)?.unwrap();
    assert_eq!(
        MessageParser::default()
            .parse(&t.mime)
            .unwrap()
            .root()
            .parts()
            .find(|p| p.is_attachment())
            .unwrap()
            .attachment_name(),
        Some("piece")
    );
    Ok(())
}

#[test]
fn le_classement_conserve_une_piece_ajoutee_ailleurs_et_respecte_le_delai_de_reprise()
-> Result<(), Error> {
    let app = banc()?;
    recu(file::inscrire(&app.db, 1, A, ALICE, &demande(OP), None)?);
    assert!(!copies_en_attente(&app.db, 1)?);
    assert!(!reserver_copie(&app.db, 1, OP)?);
    assert!(tentative(&app.db, 1, OP)?);
    terminer_smtp(&app.db, 1, OP, "accepte")?;
    assert!(copies_en_attente(&app.db, 1)?);
    assert!(reserver_copie(&app.db, 1, OP)?);
    assert!(!reserver_copie(&app.db, 1, OP)?);
    assert!(prochain(&app.db, 1)?.is_none());
    differer(&app.db, 1, OP)?;
    assert!(prochain(&app.db, 1)?.is_none());
    app.db.writer()?.execute("INSERT INTO draft_attachments(account_id,draft_id,id,name,media_type,size,received,location) VALUES(1,?1,'nouveau','modification.txt','text/plain',1,0,'1/nouveau')",[A])?;
    refus(
        file::inscrire(&app.db, 1, A, ALICE, &demande(AUTRE), None)?,
        Obstacle::Occupe,
    );
    assert_eq!(
        recu(file::inscrire(&app.db, 1, A, ALICE, &demande(OP), None)?).etat,
        "accepte"
    );
    classer(&app.db, 1, OP)?;
    classer(&app.db, 1, OP)?;
    let b = crate::brouillons::stockage::lire(&*app.db.reader()?, 1, A)?.unwrap();
    assert_eq!(b.pieces.len(), 1);
    assert!(!copies_en_attente(&app.db, 1)?);
    Ok(())
}

#[test]
fn une_modification_pendant_la_preparation_ne_transmet_jamais_l_ancienne_version()
-> Result<(), Error> {
    let app = banc()?;
    for sql in [
        "UPDATE drafts SET version=version+1 WHERE account_id=1 AND id=?1",
        "INSERT INTO draft_attachments(account_id,draft_id,id,name,media_type,size,received,location)
         VALUES(1,?1,'nouvelle','plan','text/plain',1,0,'nouvelle')"
    ] {
        let d=demande(OP);
        let fige=file::figer(&app.db,1,A,ALICE,&d,None)?.ok().unwrap();
        app.db.writer()?.execute(sql,[A])?;
        refus(file::mettre_en_file(&app.db,1,A,ALICE,&d,fige)?,Obstacle::Version);
        app.db.writer()?.execute("UPDATE drafts SET version=1 WHERE account_id=1 AND id=?1",[A])?;
    }
    assert!(prochain(&app.db, 1)?.is_none());
    Ok(())
}
#[test]
fn deux_preparations_concurrentes_lisent_le_recu_qui_a_gagne() -> Result<(), Error> {
    let app = banc()?;
    let a = demande(OP);
    let autre = demande(AUTRE);
    let premier = file::figer(&app.db, 1, A, ALICE, &a, None)?.ok().unwrap();
    let second = file::figer(&app.db, 1, A, ALICE, &autre, None)?
        .ok()
        .unwrap();
    assert_eq!(
        recu(file::mettre_en_file(&app.db, 1, A, ALICE, &a, premier)?).id,
        OP
    );
    assert_eq!(
        recu(file::mettre_en_file(&app.db, 1, A, ALICE, &autre, second)?).id,
        OP
    );
    assert_eq!(file::lire(&*app.db.reader()?, 1, AUTRE)?.unwrap().id, OP);
    assert_eq!(
        app.db
            .reader()?
            .query_row("SELECT count(*) FROM outbox", [], |r| r.get::<_, u32>(0))?,
        1
    );
    Ok(())
}
#[test]
fn l_enveloppe_exige_une_adresse_postale_complete_meme_si_le_relais_accepte_un_domaine_local()
-> Result<(), Error> {
    let app = banc()?;
    let db = app.db.writer()?;
    db.execute_batch(r#"UPDATE drafts SET recipients='{"to":[{"address":"bob@localhost"}]}'"#)?;
    drop(db);
    refus(
        file::inscrire(&app.db, 1, A, ALICE, &demande(OP), None)?,
        Obstacle::Destinataires,
    );
    Ok(())
}
