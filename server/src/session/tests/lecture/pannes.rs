//! Pannes du côté du webmail : base pleine pendant l’enregistrement d’un brouillon, session
//! expirée pendant qu’une action attend la messagerie.

use tokio::{sync::oneshot, time::timeout};

use super::{
    archivage::{depart, presentes},
    operations::{OPERATIONS, banc},
    *,
};

const BROUILLON: &str = "/api/v1/drafts/0190a1b2-0000-7000-8000-0000000000f1";
const ARCHIVAGE: &str = "0190a1b2-0000-7000-8000-0000000000f2";

fn redaction(version: u32, texte: &str) -> Value {
    json!({
        "version_attendue": version,
        "destinataires": {"to": [{"address": "zoe@exemple.test"}], "cc": [], "bcc": []},
        "objet": "Plan d’hiver",
        "texte": texte,
        "html": "",
        "format": "texte",
    })
}

#[tokio::test]
async fn pannes_base_pleine_refuse_le_brouillon_sans_perdre_sa_version_precedente()
-> Result<(), Error> {
    // La messagerie ne répond jamais : seul l’enregistrement dans la base compte ici.
    let (banc, _messagerie) = banc().await?;
    let enregistrer = |corps| {
        request(
            &banc.router,
            Method::PUT,
            BROUILLON,
            Some(&banc.cookie),
            corps,
        )
    };
    assert_eq!(
        enregistrer(redaction(0, "Première version")).await.status,
        StatusCode::OK
    );
    // La base ne peut plus grandir : un long texte n’y tient plus.
    let pages: i64 = banc
        .app
        .db
        .writer()?
        .query_row("PRAGMA page_count", [], |r| r.get(0))?;
    let limite = format!("PRAGMA max_page_count={pages}");
    banc.app.db.writer()?.query_row(&limite, [], |_| Ok(()))?;
    let long = "a".repeat(1_000_000);
    let refus = enregistrer(redaction(1, &long)).await;
    assert_eq!(refus.status, StatusCode::INSUFFICIENT_STORAGE);
    assert_eq!(refus.body["code"], "disque_plein");

    // La version enregistrée reste entière, et la base saine.
    let lu = request(
        &banc.router,
        Method::GET,
        BROUILLON,
        Some(&banc.cookie),
        Value::Null,
    )
    .await;
    assert_eq!(lu.body["version"], 1);
    assert_eq!(lu.body["texte"], "Première version");
    let verdict: String = banc
        .app
        .db
        .reader()?
        .query_row("PRAGMA integrity_check", [], |r| r.get(0))?;
    assert_eq!(verdict, "ok");

    // La place revenue, le même enregistrement passe.
    banc.app
        .db
        .writer()?
        .query_row("PRAGMA max_page_count=1073741823", [], |_| Ok(()))?;
    // Sa réponse rend le long texte : seul son statut compte ici.
    let repris = banc
        .router
        .clone()
        .oneshot(
            axum::http::Request::put(BROUILLON)
                .header("content-type", "application/json")
                .header(COOKIE, &banc.cookie)
                .body(axum::body::Body::from(redaction(1, &long).to_string()))?,
        )
        .await?;
    assert_eq!(repris.status(), StatusCode::OK);
    let (version, longueur): (u32, i64) = banc.app.db.reader()?.query_row(
        "SELECT version, length(body_text) FROM drafts WHERE id=?1",
        [BROUILLON.rsplit('/').next()],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?;
    assert_eq!((version, longueur), (2, 1_000_000));
    Ok(())
}

// Sert le dialogue, annonce l’arrivée de la commande `retenue`, puis n’y répond qu’au feu
// du test.
async fn retenir(
    socket: tokio::net::TcpStream,
    dialogue: Dialogue,
    retenue: &str,
    arrivee: oneshot::Sender<()>,
    feu: oneshot::Receiver<()>,
) {
    let mut io = BufReader::new(tls_acceptor().accept(socket).await.unwrap());
    io.write_all(b"* OK recette\r\n").await.unwrap();
    let (mut arrivee, mut feu) = (Some(arrivee), Some(feu));
    for (commande, reponse) in dialogue {
        let mut ligne = String::new();
        io.read_line(&mut ligne).await.unwrap();
        let (etiquette, recue) = ligne.trim_end().split_once(' ').unwrap();
        assert_eq!(recue, commande);
        if commande == retenue {
            arrivee.take().unwrap().send(()).unwrap();
            feu.take().unwrap().await.unwrap();
        }
        io.write_all(reponse.replace("{tag}", etiquette).as_bytes())
            .await
            .unwrap();
        io.flush().await.unwrap();
    }
}

#[tokio::test]
async fn pannes_session_expiree_pendant_un_archivage() -> Result<(), Error> {
    let (banc, listener) = banc().await?;
    banc.app.db.writer()?.execute_batch(
        "INSERT INTO folders(id,account_id,remote_path,role,uidvalidity,uidnext)
         VALUES (4,1,'Archives','archive',7,1);",
    )?;
    let deplacement = "UID MOVE 3 \"Archives\"";
    let dialogue = depart(
        "3",
        " MOVE",
        vec![
            ok(deplacement, "* OK [COPYUID 7 3 12] rangée\r\n"),
            presentes("3", ""),
        ],
    );
    let (arrivee, arrivee_annoncee) = oneshot::channel();
    let (feu, attente) = oneshot::channel();
    let messagerie = tokio::spawn(async move {
        let socket = listener.accept().await.unwrap().0;
        retenir(socket, dialogue, deplacement, arrivee, attente).await;
        listener
    });
    let demande =
        json!({"id": ARCHIVAGE, "type": "archiver", "vue": "reception", "cibles": ["1/fil"]});
    assert_eq!(
        banc.envoyer(OPERATIONS, demande).await.status,
        StatusCode::OK
    );

    // La commande attend chez la messagerie quand la session expire.
    timeout(ATTENTE_MAX, arrivee_annoncee).await??;
    banc.app
        .db
        .writer()?
        .execute("UPDATE sessions SET expires_at=0", [])?;
    let suivi = format!("{OPERATIONS}/{ARCHIVAGE}");
    let expiree = request(
        &banc.router,
        Method::GET,
        &suivi,
        Some(&banc.cookie),
        Value::Null,
    )
    .await;
    assert_eq!(expiree.status, StatusCode::UNAUTHORIZED);
    assert_eq!(expiree.body["code"], "session_expiree");

    // Sans session, l’archivage s’achève quand même, une seule fois.
    feu.send(()).unwrap();
    let listener = timeout(ATTENTE_MAX, messagerie).await??;
    let token = Token::generate()?;
    let mut ecriture = banc.app.db.writer()?;
    store::open(&mut ecriture, 1, ALICE.to_owned(), &token, None, 300)?;
    drop(ecriture);
    let cookie = format!("{COOKIE_NAME}={}", token.encode());
    let conclue = timeout(ATTENTE_MAX, async {
        loop {
            let suivi = request(
                &banc.router,
                Method::GET,
                &suivi,
                Some(&cookie),
                Value::Null,
            )
            .await;
            if suivi.body["etat"] != "en_attente" {
                return suivi.body;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await?;
    assert_eq!(conclue["etat"], "confirmee");
    let reception = request(
        &banc.router,
        Method::GET,
        "/api/v1/views/reception",
        Some(&cookie),
        Value::Null,
    )
    .await;
    assert!(!reception.body.to_string().contains("1/fil"));
    assert!(
        timeout(std::time::Duration::from_millis(50), listener.accept())
            .await
            .is_err()
    );
    Ok(())
}

#[tokio::test]
async fn pannes_tres_gros_html_se_lit_entier_assaini_sans_alourdir_l_index() -> Result<(), Error> {
    let app = TestApp::new()?;
    let router = routes(&app, true, config());
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let cookie = preparer(&app, listener.local_addr()?.port())?;
    // Cinq mégaoctets de HTML, un script à retirer et une fin repérable.
    let ligne = "<p onclick=\"x()\">Ligne du relevé annuel, sans rien d’autre.</p>";
    let html = format!(
        "{}<script>alert(1)</script><p>FIN DU RELEVÉ</p>",
        ligne.repeat(80_000)
    );
    let mime =
        format!("MIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8\r\n\r\n{html}\r\n");
    let mut lecture = selection("EXAMINE", 1);
    lecture.push(ok(
        "UID FETCH 3 (UID BODY.PEEK[])",
        &format!("* 1 FETCH (UID 3 BODY[] {{{}}}\r\n{mime})\r\n", mime.len()),
    ));
    let _messagerie = imap_peer(listener, vec![lecture]);
    let reponse = router
        .clone()
        .oneshot(
            Request::get(ID)
                .header(COOKIE, &cookie)
                .body(Body::empty())?,
        )
        .await?;
    assert_eq!(reponse.status(), StatusCode::OK);
    let lettre: Value = serde_json::from_slice(&to_bytes(reponse.into_body(), usize::MAX).await?)?;
    assert_eq!(lettre["etat"], "disponible");
    let rendu = lettre["contenu"]["html"].as_str().unwrap_or_default();
    assert_eq!(rendu.matches("Ligne du relevé annuel").count(), 80_000);
    assert!(rendu.contains("FIN DU RELEVÉ"));
    for absent in ["<script", "alert(1)", "onclick"] {
        assert!(!rendu.contains(absent), "{absent}");
    }
    // L’index de recherche n’en garde que les 100 000 premiers octets, coupés entre deux
    // caractères.
    let indexe: i64 = app.db.reader()?.query_row(
        "SELECT length(CAST(body AS BLOB)) FROM message_search
         WHERE rowid=(SELECT rowid FROM messages WHERE folder_id=1 AND uid=3)",
        [],
        |r| r.get(0),
    )?;
    assert_eq!(indexe, 100_000);
    Ok(())
}

#[tokio::test]
async fn pannes_piece_au_dela_de_la_limite_refusee_sans_rien_garder() -> Result<(), Error> {
    let (banc, _messagerie) = banc().await?;
    let cree = request(
        &banc.router,
        Method::PUT,
        BROUILLON,
        Some(&banc.cookie),
        redaction(0, "Avec le plan"),
    )
    .await;
    assert_eq!(cree.status, StatusCode::OK);
    // Pièce annoncée d’un octet de plus que la limite par défaut de 25 Mio.
    let limite: u64 = 25 * 1024 * 1024;
    let piece = "0190a1b2-0000-7000-8000-0000000000f3";
    let refus = banc
        .router
        .clone()
        .oneshot(
            Request::post(format!("{BROUILLON}/attachments"))
                .header(COOKIE, &banc.cookie)
                .header("x-pli-piece", piece)
                .header("x-pli-nom", "plan.pdf")
                .header("content-type", "application/pdf")
                .header("x-pli-taille", (limite + 1).to_string())
                .header("x-pli-position", "0")
                .body(Body::from("0"))?,
        )
        .await?;
    assert_eq!(refus.status(), StatusCode::PAYLOAD_TOO_LARGE);
    let corps: Value = serde_json::from_slice(&to_bytes(refus.into_body(), 4096).await?)?;
    assert_eq!(corps["code"], "piece_trop_grosse");
    assert_eq!(corps["taille_max"], limite);
    // Rien n’est gardé : ni fichier, ni pièce au brouillon.
    assert!(!banc.app.db.fichiers().join("1").join(piece).exists());
    let lu = request(
        &banc.router,
        Method::GET,
        BROUILLON,
        Some(&banc.cookie),
        Value::Null,
    )
    .await;
    assert_eq!(lu.body["pieces"], json!([]));
    Ok(())
}
