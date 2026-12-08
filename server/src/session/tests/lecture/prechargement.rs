use std::time::Duration;
use tokio::{sync::oneshot, task::JoinHandle, time::timeout};

use super::*;

const PRECHARGE: &str = "/api/v1/messages/1-1-3?prechargement=1";

fn corps(uid: u32) -> Dialogue {
    let mut dialogue = selection("EXAMINE", 1);
    dialogue.push(ok(
        &format!("UID FETCH {uid} (UID BODY.PEEK[])"),
        &format!(
            "* 1 FETCH (UID {uid} BODY[] {{{}}}\r\n{MIME})\r\n",
            MIME.len()
        ),
    ));
    dialogue
}

#[tokio::test]
async fn un_prechargement_laisse_la_lettre_non_lue_et_refuse_un_courrier_trop_gros()
-> Result<(), Error> {
    let app = TestApp::new()?;
    let router = routes(&app, true, config());
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let cookie = preparer(&app, listener.local_addr()?.port())?;
    // Une lettre à la limite du préchargement, une autre juste au-delà.
    app.db.writer()?.execute_batch(r#"INSERT INTO messages(account_id,folder_id,uidvalidity,uid,thread_id,sender_address,sender_name,subject,received_at,recipients,flags,size,has_attachments,snippet)
        VALUES(1,1,1,4,'1/limite','noa@recette.test','Noa','Limite',100,'{"to":[]}','[]',262144,0,''),
              (1,1,1,5,'1/lourde','noa@recette.test','Noa','Lourde',100,'{"to":[]}','[]',262145,1,'');"#)?;
    // Chaque échange s’arrête au corps : une commande STORE le romprait.
    let peer = imap_peer(listener, vec![corps(3), corps(4), corps(5)]);
    let get = |chemin| request(&router, Method::GET, chemin, Some(&cookie), Value::Null);
    let precharge = get(PRECHARGE).await;
    assert_eq!(
        (precharge.status, &precharge.body["etat"]),
        (StatusCode::OK, &json!("disponible"))
    );
    assert_eq!(get(FIL).await.body[0]["non_lu"], true);
    let drapeaux: String =
        app.db
            .reader()?
            .query_row("SELECT flags FROM messages WHERE uid=3", [], |r| r.get(0))?;
    assert_eq!(drapeaux, r#"["\\Flagged"]"#);
    // La lettre préchargée se lit ensuite sans nouvelle récupération.
    assert_eq!(get(ID).await.body, precharge.body);
    let limite = get("/api/v1/messages/1-1-4?prechargement=1").await;
    assert_eq!(limite.body["etat"], "disponible");
    let lourde = get("/api/v1/messages/1-1-5?prechargement=1").await;
    assert_eq!(
        (lourde.status, &lourde.body["code"]),
        (StatusCode::PAYLOAD_TOO_LARGE, &json!("corps_trop_gros"))
    );
    // Ouverte par l’utilisateur, la lettre lourde se lit.
    assert_eq!(
        get("/api/v1/messages/1-1-5").await.body["etat"],
        "disponible"
    );
    timeout(Duration::from_secs(2), peer).await??;
    Ok(())
}

// Messagerie qui retient le corps demandé jusqu’à `liberer`, puis dit si une seconde
// connexion est venue le chercher.
fn messagerie_retenue(
    listener: TcpListener,
    arrive: oneshot::Sender<()>,
    liberer: oneshot::Receiver<()>,
) -> JoinHandle<bool> {
    tokio::spawn(async move {
        let socket = listener.accept().await.unwrap().0;
        let mut io = BufReader::new(tls_acceptor().accept(socket).await.unwrap());
        io.write_all(b"* OK recette\r\n").await.unwrap();
        let mut attente = Some((arrive, liberer));
        let mut ligne = String::new();
        while io.read_line(&mut ligne).await.unwrap_or_default() != 0 {
            let (etiquette, commande) = ligne.trim_end().split_once(' ').unwrap();
            let donnees = if commande.starts_with("EXAMINE") {
                "* OK [UIDVALIDITY 1] valable\r\n".to_owned()
            } else if let Some((arrive, liberer)) =
                attente.take_if(|_| commande == "UID FETCH 3 (UID BODY.PEEK[])")
            {
                arrive.send(()).unwrap();
                liberer.await.unwrap();
                format!("* 1 FETCH (UID 3 BODY[] {{{}}}\r\n{MIME})\r\n", MIME.len())
            } else {
                String::new()
            };
            let reponse = format!("{donnees}{etiquette} OK terminé\r\n");
            io.write_all(reponse.as_bytes()).await.unwrap();
            io.flush().await.unwrap();
            ligne.clear();
        }
        timeout(Duration::from_millis(300), listener.accept())
            .await
            .is_ok()
    })
}

#[tokio::test]
async fn des_lectures_rejoignent_le_prechargement_deja_parti() -> Result<(), Error> {
    let app = TestApp::new()?;
    let router = routes(&app, true, config());
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let cookie = preparer(&app, listener.local_addr()?.port())?;
    let (arrive, parti) = oneshot::channel();
    let (liberer, retenu) = oneshot::channel();
    let peer = messagerie_retenue(listener, arrive, retenu);
    let demander = |chemin: &'static str| {
        let (router, cookie) = (router.clone(), cookie.clone());
        tokio::spawn(async move {
            request(&router, Method::GET, chemin, Some(&cookie), Value::Null).await
        })
    };
    let prechargement = demander(PRECHARGE);
    timeout(Duration::from_secs(2), parti).await??;
    let lectures = [demander(ID), demander(ID)];
    tokio::time::sleep(Duration::from_millis(100)).await;
    liberer.send(()).unwrap();
    for demande in [prechargement].into_iter().chain(lectures) {
        let reponse = timeout(Duration::from_secs(2), demande).await??;
        assert_eq!(reponse.body["etat"], "disponible");
    }
    assert!(!peer.await?, "le corps n’est récupéré qu’une fois");
    Ok(())
}
