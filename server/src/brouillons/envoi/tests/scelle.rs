//! Lettres signées ou chiffrées par le navigateur : l’entité PGP/MIME part telle quelle
//! sous les en-têtes que compose le serveur.

use super::*;

/// Entité chiffrée minimale, telle que la construit le navigateur.
const CHIFFREE: &str = "Content-Type: multipart/encrypted; protocol=\"application/pgp-encrypted\";\r\n boundary=\"pli\"\r\n\r\n--pli\r\nContent-Type: application/pgp-encrypted\r\n\r\nVersion: 1\r\n\r\n--pli\r\nContent-Type: application/octet-stream; name=\"encrypted.asc\"\r\n\r\n-----BEGIN PGP MESSAGE-----\r\n\r\nwcBMA0secret\r\n-----END PGP MESSAGE-----\r\n\r\n--pli--\r\n";
const SIGNEE: &str = "Content-Type: multipart/signed; micalg=pgp-sha256;\r\n protocol=\"application/pgp-signature\"; boundary=\"s\"\r\n\r\n--s\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\nBonjour\r\n--s\r\nContent-Type: application/pgp-signature; name=\"signature.asc\"\r\n\r\n-----BEGIN PGP SIGNATURE-----\r\n\r\nwsBz\r\n-----END PGP SIGNATURE-----\r\n--s--\r\n";

fn scellee(op: &str, entite: &str) -> Demande {
    Demande {
        corps_pgp: Some(entite.into()),
        ..demande(op)
    }
}

#[test]
fn accepte_une_entite_signee_ou_chiffree_et_rien_d_autre() {
    use super::super::pgp::valide;
    assert!(valide(CHIFFREE));
    assert!(valide(SIGNEE));
    let refusees = [
        // Fins de ligne nues, octet non ASCII, en-tête sans fin.
        CHIFFREE.replace("\r\n", "\n"),
        CHIFFREE.replace("Version: 1", "Version: 1é"),
        CHIFFREE.replace("\r\n\r\n", "\r\n"),
        // Un en-tête de lettre glissé dans l’entité, ou un second type.
        format!("Bcc: cache@recette.test\r\n{CHIFFREE}"),
        format!("Subject: Autre\r\n{SIGNEE}"),
        format!("Content-Type: text/plain\r\n{CHIFFREE}"),
        // Une autre forme, ou le protocole d’une autre forme.
        CHIFFREE.replace("multipart/encrypted", "multipart/mixed"),
        CHIFFREE.replace(
            "application/pgp-encrypted\";",
            "application/pgp-signature\";",
        ),
        SIGNEE.replace("protocol=\"application/pgp-signature\"; ", ""),
        "Content-Type: text/plain\r\n\r\nEn clair\r\n".into(),
        String::new(),
    ];
    for entite in refusees {
        assert!(!valide(&entite), "{entite:?}");
    }
    // Une entité peut aussi dire son encodage, en majuscules ou non.
    assert!(valide(&format!(
        "content-transfer-encoding: 7bit\r\n{CHIFFREE}"
    )));
}

#[test]
fn compose_les_en_tetes_du_brouillon_autour_de_l_entite_sans_le_texte_en_clair() -> Result<(), Error>
{
    let app = banc()?;
    std::fs::create_dir_all(app.db.fichiers().join("1"))?;
    std::fs::write(app.db.fichiers().join("1/plan"), b"ABC")?;
    app.db.writer()?.execute("INSERT INTO draft_attachments(account_id,draft_id,id,name,media_type,size,received,location)
        VALUES(1,?1,'plan','Plan.txt','text/plain',3,3,'1/plan')",[A])?;
    recu(file::inscrire(
        &app.db,
        COMPTE_ALICE,
        A,
        ALICE,
        &scellee(OP, CHIFFREE),
        None,
    )?);
    let t = prochain(&app.db, COMPTE_ALICE)?.unwrap();
    assert_eq!(
        t.destinataires,
        ["bob@recette.test", "discret@recette.test"]
    );
    assert_eq!(t.cci, b"Bcc: <discret@recette.test>\r\n");
    // L’entité suit les en-têtes, octet pour octet, et la lettre ne dit rien de plus.
    assert!(t.mime.ends_with(CHIFFREE.as_bytes()));
    let texte = String::from_utf8(t.mime.clone())?;
    for clair in ["Texte", "ABC", "Plan.txt", "X-Pli-Draft", "Bcc"] {
        assert!(!texte.contains(clair), "{clair}");
    }
    let m = MessageParser::default().parse(&t.mime).unwrap();
    assert_eq!(m.message_id(), Some(t.message_id.as_str()));
    assert_eq!(m.subject(), Some("Objet"));
    assert_eq!(m.from().unwrap().first().unwrap().address(), Some(ALICE));
    assert_eq!(m.to().unwrap().first().unwrap().address(), Some(BOB));
    assert_eq!(
        m.in_reply_to().unwrap().iter().collect::<Vec<_>>(),
        ["parent@recette.test"]
    );
    let genre = m.content_type().unwrap();
    assert_eq!(
        (genre.ctype(), genre.subtype()),
        ("multipart", Some("encrypted"))
    );
    assert_eq!(texte.matches("MIME-Version").count(), 1);
    Ok(())
}

#[test]
fn refuse_une_entite_mal_formee_une_piece_incomplete_ou_reprise() -> Result<(), Error> {
    let app = banc()?;
    refus(
        file::inscrire(
            &app.db,
            COMPTE_ALICE,
            A,
            ALICE,
            &scellee(OP, "Content-Type: text/plain\r\n\r\nEn clair\r\n"),
            None,
        )?,
        Obstacle::CorpsPgp,
    );
    app.db.writer()?.execute("INSERT INTO draft_attachments(account_id,draft_id,id,name,media_type,size,received,location)
        VALUES(1,?1,'plan','Plan.txt','text/plain',3,1,'1/plan')",[A])?;
    refus(
        file::inscrire(&app.db, COMPTE_ALICE, A, ALICE, &scellee(OP, SIGNEE), None)?,
        Obstacle::Pieces,
    );
    // Une pièce reprise d’une lettre reçue n’a pas pu entrer dans l’entité.
    app.db.writer()?.execute_batch(
        "DELETE FROM draft_attachments;
         UPDATE drafts SET forwarded='[{\"partie\":2,\"nom\":\"a.pdf\",\"mime\":\"application/pdf\",\"taille\":3}]'",
    )?;
    refus(
        file::inscrire(&app.db, COMPTE_ALICE, A, ALICE, &scellee(OP, SIGNEE), None)?,
        Obstacle::Pieces,
    );
    assert!(prochain(&app.db, COMPTE_ALICE)?.is_none());
    Ok(())
}

#[test]
fn refuse_un_transfert_qui_reprend_la_lettre_et_scelle_une_reponse() -> Result<(), Error> {
    // Un transfert reprend des pièces de la lettre d’origine, ou la joint tout entière :
    // ni l’une ni l’autre n’a pu entrer dans l’entité scellée par le navigateur.
    for genre in ["forward", "forward-eml"] {
        let app = transfert(genre)?;
        refus(
            file::inscrire(&app.db, COMPTE_ALICE, A, ALICE, &scellee(OP, SIGNEE), None)?,
            Obstacle::Pieces,
        );
    }
    // Une réponse ne reprend rien de sa lettre d’origine : elle se scelle.
    let app = transfert("reply")?;
    recu(file::inscrire(
        &app.db,
        COMPTE_ALICE,
        A,
        ALICE,
        &scellee(OP, SIGNEE),
        None,
    )?);
    Ok(())
}
