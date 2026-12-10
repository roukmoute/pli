use futures_util::StreamExt;
use mail_parser::MessageParser;

use super::{
    operations::{Banc, banc, messagerie, sans_autre_commande},
    *,
};

const PAGE: &str = "<p onclick=3Dx>Page</p>=\r\n<script>alert(1)</script>";
const DESSIN: &str = "<svg xmlns='http://www.w3.org/2000/svg'><script>alert(2)</script></svg>";

// Base64 enveloppé à 76 caractères, comme dans une lettre.
fn base64(octets: &[u8]) -> String {
    const ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut texte = Vec::new();
    for groupe in octets.chunks(3) {
        let n = groupe.iter().fold(0u32, |n, &o| n << 8 | u32::from(o)) << (8 * (3 - groupe.len()));
        for rang in 0..4 {
            texte.push(if rang <= groupe.len() {
                ALPHABET[(n >> (18 - 6 * rang) & 63) as usize]
            } else {
                b'='
            });
        }
    }
    texte
        .chunks(76)
        .map(|ligne| String::from_utf8(ligne.to_vec()).unwrap())
        .collect::<Vec<_>>()
        .join("\r\n")
}

// Des octets de toutes valeurs, sans calcul qu’une mutation changerait des deux côtés.
fn pdf() -> Vec<u8> {
    let mut octets = b"%PDF-1.4\n".to_vec();
    octets.extend((u8::MIN..=u8::MAX).cycle().take(100_000));
    octets
}

fn lettre() -> String {
    format!(
        concat!(
            "MIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=a\r\n\r\n",
            "--a\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nLe plan.\r\n",
            "--a\r\nContent-Type: application/pdf\r\n",
            "Content-Disposition: attachment; filename=\"plan à jour.pdf\"\r\n",
            "Content-Transfer-Encoding: base64\r\n\r\n{}\r\n",
            "--a\r\nContent-Type: text/html; charset=utf-8\r\n",
            "Content-Disposition: attachment; filename=page.html\r\n",
            "Content-Transfer-Encoding: quoted-printable\r\n\r\n{}\r\n",
            "--a\r\nContent-Type: image/svg+xml\r\nContent-Disposition: attachment; filename=dessin.svg\r\n\r\n{}\r\n",
            "--a--\r\n"
        ),
        base64(&pdf()),
        PAGE,
        DESSIN
    )
}

// Partie telle que la messagerie la rend, et son contenu une fois décodé.
fn partie(lettre: &str, nom: &str) -> (String, Vec<u8>) {
    let message = MessageParser::default().parse(lettre.as_bytes()).unwrap();
    let part = message
        .root()
        .parts()
        .find(|p| p.attachment_name() == Some(nom))
        .unwrap();
    (
        String::from_utf8(part.raw_body().to_vec()).unwrap(),
        part.decoded().into_owned(),
    )
}

fn lecture(lettre: &str) -> Dialogue {
    let mut dialogue = selection("EXAMINE", 1);
    dialogue.push(ok(
        "UID FETCH 3 (UID BODY.PEEK[])",
        &format!(
            "* 3 FETCH (UID 3 BODY[] {{{}}}\r\n{lettre})\r\n",
            lettre.len()
        ),
    ));
    dialogue
}

// Lecture d’une partie, tranche par tranche, comme la messagerie la livre.
fn tranches(section: &str, brut: &str) -> Dialogue {
    let mut dialogue = selection("EXAMINE", 1);
    for (i, tranche) in brut.as_bytes().chunks(65_536).enumerate() {
        let position = i * 65_536;
        dialogue.push(ok(
            &format!("UID FETCH 3 (UID BODY.PEEK[{section}]<{position}.65536>)"),
            &format!(
                "* 3 FETCH (UID 3 BODY[{section}]<{position}> {{{}}}\r\n{})\r\n",
                tranche.len(),
                std::str::from_utf8(tranche).unwrap()
            ),
        ));
    }
    dialogue
}

async fn telecharger(banc: &Banc, cookie: &str, partie: &str) -> Result<Response, Error> {
    Ok(banc
        .router
        .clone()
        .oneshot(
            Request::get(format!("{ID}/parts/{partie}"))
                .header(COOKIE, cookie)
                .body(Body::empty())?,
        )
        .await?)
}

#[tokio::test]
async fn sert_une_piece_decodee_au_fil_de_la_messagerie() -> Result<(), Error> {
    let (banc, listener) = banc().await?;
    let lettre = lettre();
    let (brut, decode) = partie(&lettre, "plan à jour.pdf");
    assert_eq!(decode, pdf());
    let (pair, mut suivi) = messagerie(listener, vec![lecture(&lettre), tranches("2", &brut)]);
    let contenu = banc.lire(ID).await;
    assert_eq!(contenu["version"], crate::lecture::VERSION_DU_RENDU);
    assert_eq!(
        contenu["contenu"]["pieces"],
        json!([
            {"nom":"plan à jour.pdf","mime":"application/pdf","taille":decode.len(),"partie":"2","encodage":2,"servi":"application/pdf"},
            {"nom":"page.html","mime":"text/html","taille":46,"partie":"3","encodage":1,"servi":"application/octet-stream"},
            {"nom":"dessin.svg","mime":"image/svg+xml","taille":DESSIN.len(),"partie":"4","encodage":0,"servi":"application/octet-stream"}
        ])
    );
    suivi.recv().await;
    let reponse = telecharger(&banc, &banc.cookie, "2").await?;
    assert_eq!(reponse.status(), StatusCode::OK);
    let entetes = reponse.headers();
    assert_eq!(entetes["content-type"], "application/pdf");
    assert_eq!(
        entetes["content-disposition"],
        "attachment; filename*=UTF-8''plan%20%C3%A0%20jour%2Epdf"
    );
    assert_eq!(entetes["x-content-type-options"], "nosniff");
    assert_eq!(
        entetes["content-security-policy"],
        "default-src 'none'; sandbox"
    );
    let mut flux = reponse.into_body().into_data_stream();
    let premier = flux.next().await.unwrap()?;
    // La première tranche part avant que la messagerie ait livré les suivantes.
    assert!(suivi.try_recv().is_err());
    assert!(!premier.is_empty() && premier.len() < decode.len());
    let mut recu = premier.to_vec();
    while let Some(morceau) = flux.next().await {
        recu.extend_from_slice(&morceau?);
    }
    assert_eq!(recu, decode);
    sans_autre_commande(pair).await
}

#[tokio::test]
async fn sert_une_page_ou_un_dessin_comme_un_simple_fichier() -> Result<(), Error> {
    let (banc, listener) = banc().await?;
    let lettre = lettre();
    let (page, html) = partie(&lettre, "page.html");
    let (dessin, svg) = partie(&lettre, "dessin.svg");
    let (pair, _) = messagerie(
        listener,
        vec![
            lecture(&lettre),
            tranches("3", &page),
            tranches("4", &dessin),
        ],
    );
    banc.lire(ID).await;
    assert_eq!(html, b"<p onclick=x>Page</p><script>alert(1)</script>");
    for (section, nom, attendu) in [("3", "page%2Ehtml", html), ("4", "dessin%2Esvg", svg)] {
        let reponse = telecharger(&banc, &banc.cookie, section).await?;
        assert_eq!(
            reponse.headers()["content-type"],
            "application/octet-stream"
        );
        assert_eq!(
            reponse.headers()["content-disposition"],
            format!("attachment; filename*=UTF-8''{nom}")
        );
        assert_eq!(to_bytes(reponse.into_body(), 4096).await?.as_ref(), attendu);
    }
    sans_autre_commande(pair).await
}

#[tokio::test]
async fn refuse_une_piece_inconnue_etrangere_sans_rendu_ou_disparue() -> Result<(), Error> {
    let (banc, listener) = banc().await?;
    let lettre = lettre();
    let (brut, _) = partie(&lettre, "plan à jour.pdf");
    let mut disparue = selection("EXAMINE", 1);
    disparue.push(ok(
        "UID FETCH 3 (UID BODY.PEEK[2]<0.65536>)",
        "* 3 FETCH (UID 3 BODY[3]<0> {2}\r\nab)\r\n* 3 FETCH (UID 3 BODY[2]<9> {2}\r\nab)\r\n",
    ));
    let mut refusee = selection("EXAMINE", 1);
    refusee.push((
        "UID FETCH 3 (UID BODY.PEEK[2]<0.65536>)".into(),
        "{tag} NO illisible\r\n".into(),
    ));
    // La première tranche arrive, la deuxième manque.
    let mut interrompue = tranches("2", &brut);
    interrompue.truncate(interrompue.len() - 2);
    interrompue.push(ok("UID FETCH 3 (UID BODY.PEEK[2]<65536.65536>)", ""));
    let (pair, _) = messagerie(
        listener,
        vec![lecture(&lettre), disparue, refusee, interrompue],
    );
    banc.lire(ID).await;
    for partie in ["9", "1", "2.1", "x"] {
        let reponse = telecharger(&banc, &banc.cookie, partie).await?;
        assert_eq!(reponse.status(), StatusCode::NOT_FOUND, "{partie}");
    }
    assert_eq!(
        telecharger(&banc, &banc.cookie, "2").await?.status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        telecharger(&banc, &banc.cookie, "2").await?.status(),
        StatusCode::SERVICE_UNAVAILABLE
    );
    let reponse = telecharger(&banc, &banc.cookie, "2").await?;
    assert_eq!(reponse.status(), StatusCode::OK);
    assert!(to_bytes(reponse.into_body(), 200_000).await.is_err());
    // Une autre boîte, une lettre inconnue ou un rendu périmé ne livrent rien.
    let autre = Token::generate()?;
    store::open(
        &mut *banc.app.db.writer()?,
        2,
        "bob@recette.test".into(),
        &autre,
        None,
        300,
    )?;
    let autre = format!("{COOKIE_NAME}={}", autre.encode());
    assert_eq!(
        telecharger(&banc, &autre, "2").await?.status(),
        StatusCode::NOT_FOUND
    );
    let inconnue = banc
        .router
        .clone()
        .oneshot(
            Request::get("/api/v1/messages/1-1-9/parts/2")
                .header(COOKIE, &banc.cookie)
                .body(Body::empty())?,
        )
        .await?;
    assert_eq!(inconnue.status(), StatusCode::NOT_FOUND);
    banc.app
        .db
        .writer()?
        .execute("UPDATE message_bodies SET render_version=1", [])?;
    assert_eq!(
        telecharger(&banc, &banc.cookie, "2").await?.status(),
        StatusCode::NOT_FOUND
    );
    sans_autre_commande(pair).await
}
