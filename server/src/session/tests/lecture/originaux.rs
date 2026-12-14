use super::{
    operations::{Banc, banc, messagerie, sans_autre_commande},
    *,
};

const A: &str = "0190a1b2-0000-7000-8000-000000000081";
const ENTETES: &str = "Subject: Premier\r\nX-Visite: un\r\n deux\r\nX-Visite: trois\r\n\r\n";

async fn exporter(banc: &Banc, action: &str) -> Result<axum::response::Response, Error> {
    Ok(banc
        .router
        .clone()
        .oneshot(
            Request::get(format!("{ID}/{action}"))
                .header(COOKIE, &banc.cookie)
                .body(Body::empty())?,
        )
        .await?)
}

fn morceau(position: usize, taille: usize, texte: &str) -> (String, String) {
    let commande = format!("UID FETCH 3 (UID RFC822.SIZE BODY.PEEK[]<{position}.65536>)");
    let reponse = format!(
        "* 5 FETCH (UID 3 RFC822.SIZE {taille} BODY[]<{position}> {{{}}}\r\n{texte})\r\n",
        texte.len()
    );
    ok(&commande, &reponse)
}

#[tokio::test]
async fn conserve_les_octets_les_plis_et_les_drapeaux_pendant_un_export() -> Result<(), Error> {
    let (banc, listener) = banc().await?;
    let mut entetes = selection("EXAMINE", 1);
    entetes.push(ok("UID FETCH 3 (UID BODY.PEEK[HEADER])", &format!("* 2 FETCH (UID 88 BODY[HEADER] {{3}}\r\nnon)\r\n* 1 FETCH (UID 3 BODY[HEADER] {{{}}}\r\n{ENTETES})\r\n", ENTETES.len())));
    let texte = format!("{ENTETES}{}fin", "a".repeat(140_000));
    let mut eml = selection("EXAMINE", 1);
    for (i, tranche) in texte.as_bytes().chunks(65_536).enumerate() {
        eml.push(morceau(
            i * 65_536,
            texte.len(),
            std::str::from_utf8(tranche)?,
        ));
    }
    let (pair, _) = messagerie(listener, vec![entetes, eml]);
    let rep = exporter(&banc, "headers").await?;
    assert_eq!(rep.headers()["content-type"], "text/plain; charset=utf-8");
    assert_eq!(
        to_bytes(rep.into_body(), 4096).await?.as_ref(),
        ENTETES.as_bytes()
    );
    let rep = exporter(&banc, "eml").await?;
    assert_eq!(rep.headers()["content-type"], "message/rfc822");
    assert_eq!(
        rep.headers()["content-disposition"],
        "attachment; filename=\"message.eml\""
    );
    assert_eq!(rep.headers()["content-length"], texte.len().to_string());
    assert_eq!(
        to_bytes(rep.into_body(), texte.len()).await?.as_ref(),
        texte.as_bytes()
    );
    assert_eq!(banc.lire(FIL).await[0]["non_lu"], true);
    sans_autre_commande(pair).await
}

#[tokio::test]
async fn un_original_manquant_etranger_ou_incomplet_ne_se_telecharge_pas() -> Result<(), Error> {
    let (banc, listener) = banc().await?;
    let mut mauvaise = selection("EXAMINE", 1);
    mauvaise.push(ok(
        "UID FETCH 3 (UID RFC822.SIZE BODY.PEEK[]<0.65536>)",
        "* 1 FETCH (UID 3 RFC822.SIZE 4 BODY[]<2> {2}\r\nAB)\r\n",
    ));
    let mut tronquee = selection("EXAMINE", 1);
    tronquee.push(morceau(0, 4, "ab"));
    let mut perte = selection("EXAMINE", 1);
    perte.push(morceau(0, 65_537, &"a".repeat(65_536)));
    perte.push(morceau(65_536, 65_538, "bc"));
    let (pair, _) = messagerie(
        listener,
        vec![mauvaise, tronquee, perte, selection("EXAMINE", 2)],
    );
    for path in ["headers", "eml", "forward-eml"] {
        let url = format!("/api/v1/messages/999-1-3/{path}");
        let reponse = if path == "forward-eml" {
            banc.envoyer(&url, json!({"id":A})).await
        } else {
            request(
                &banc.router,
                Method::GET,
                &url,
                Some(&banc.cookie),
                Value::Null,
            )
            .await
        };
        assert_eq!(reponse.status, StatusCode::NOT_FOUND);
    }
    assert_eq!(
        exporter(&banc, "eml").await?.status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        exporter(&banc, "eml").await?.status(),
        StatusCode::SERVICE_UNAVAILABLE
    );
    assert!(
        to_bytes(exporter(&banc, "eml").await?.into_body(), 70_000)
            .await
            .is_err()
    );
    assert_eq!(
        exporter(&banc, "headers").await?.status(),
        StatusCode::SERVICE_UNAVAILABLE
    );
    sans_autre_commande(pair).await
}

#[tokio::test]
async fn un_eml_a_la_limite_est_joint_et_un_octet_de_plus_est_refuse() -> Result<(), Error> {
    use crate::{brouillons, sync::Synchronizer};
    let app = TestApp::new()?;
    let synchroniseur = Synchronizer::start(app.db.clone(), config().key, true)?;
    let source = format!("{ENTETES}Bonjour\r\n");
    let route = brouillons::router(
        synchroniseur.lecteur(),
        brouillons::Limite(source.len() as u64),
        crate::mes_fichiers::quota::Quota::parse(None)?,
    )
    .with_state(app.db.clone());
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let cookie = preparer(&app, listener.local_addr()?.port())?;
    let mut echanges = Vec::new();
    for texte in [source.clone(), format!("{source}x")] {
        let mut echange = selection("EXAMINE", 1);
        echange.push(morceau(0, texte.len(), &texte));
        echanges.push(echange);
    }
    let (pair, _) = messagerie(listener, echanges);
    for (id, statut) in [
        (A, StatusCode::OK),
        (
            "0190a1b2-0000-7000-8000-000000000082",
            StatusCode::PAYLOAD_TOO_LARGE,
        ),
    ] {
        let rep = route
            .clone()
            .oneshot(
                Request::post("/v1/messages/1-1-3/forward-eml")
                    .header(COOKIE, &cookie)
                    .header("content-type", "application/json")
                    .body(Body::from(json!({"id":id}).to_string()))?,
            )
            .await?;
        assert_eq!(rep.status(), statut);
    }
    let copie: Vec<u8> =
        app.db
            .reader()?
            .query_row("SELECT source FROM draft_originals", [], |r| r.get(0))?;
    assert_eq!(copie, source.as_bytes());
    sans_autre_commande(pair).await
}

#[test]
fn le_depot_restitue_l_original_enregistre_comme_piece_mime() -> Result<(), Error> {
    let app = TestApp::new()?;
    let source = format!("{ENTETES}Bonjour depuis le message joint.\r\n");
    {
        let db = app.db.writer()?;
        db.execute_batch(BOITES_DE_TEST)?;
        db.execute(
            "INSERT INTO drafts(account_id,id,identity,recipients,subject,body_text,body_html)
             VALUES(1,?1,?2,'{}','Fwd: Premier','','')",
            rusqlite::params![A, ALICE],
        )?;
        db.execute(
            "INSERT INTO draft_originals(account_id,draft_id,source) VALUES(1,?1,?2)",
            rusqlite::params![A, source.as_bytes()],
        )?;
    }
    let attente = crate::brouillons::prochain(&app.db, 1)?.unwrap();
    let copie = attente.lettre.unwrap();
    let lettre = mail_parser::MessageParser::default().parse(&copie).unwrap();
    let piece = lettre
        .root()
        .parts()
        .find(|p| p.attachment_name() == Some("message.eml"))
        .unwrap();
    assert_eq!(piece.decoded().as_ref(), source.as_bytes());
    Ok(())
}

#[tokio::test]
async fn le_brouillon_garde_une_copie_exacte_de_la_lettre_choisie() -> Result<(), Error> {
    let (banc, listener) = banc().await?;
    let source = format!("{ENTETES}Le courrier original.\r\n");
    let lecture = || {
        let mut d = selection("EXAMINE", 1);
        d.push(morceau(0, source.len(), &source));
        d
    };
    let (pair, _) = messagerie(listener, vec![lecture(), lecture()]);
    let url = format!("{ID}/forward-eml");
    for _ in 0..2 {
        let rep = banc.envoyer(&url, json!({"id":A})).await;
        assert_eq!(rep.status, StatusCode::OK);
        assert_eq!(
            rep.body["pieces_reprises"],
            json!([{"partie":0,"nom":"message.eml","mime":"message/rfc822","taille":source.len()}])
        );
        assert_eq!(rep.body["origine"]["genre"], "forward-eml");
        assert_eq!(rep.body["objet"], "Fwd: Premier");
        assert_eq!(rep.body["texte"], "");
    }
    let db = banc.app.db.reader()?;
    let octets: Vec<u8> = db.query_row(
        "SELECT source FROM draft_originals WHERE account_id=1 AND draft_id=?1",
        [A],
        |r| r.get(0),
    )?;
    assert_eq!(octets, source.as_bytes());
    assert_eq!(banc.lire(FIL).await[0]["non_lu"], true);
    sans_autre_commande(pair).await
}
