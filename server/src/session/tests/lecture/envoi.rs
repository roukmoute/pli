//! Reçus HTTP et échanges de la file d’envoi avec deux serveurs locaux de recette.

use super::{
    operations::{Banc, banc},
    *,
};
use tokio::{
    io::{AsyncRead, AsyncWrite},
    time::{Duration, timeout},
};

const A: &str = "0190a1b2-0000-7000-8000-000000000001";
const OP: &str = "0190a1b2-0000-7000-8000-000000000011";
fn creer(b: &Banc) -> Result<(), Error> {
    b.app.db.writer()?.execute(r#"INSERT INTO drafts(account_id,id,identity,recipients,subject,body_text,body_html,deposit)
        VALUES(1,?1,'alice@recette.test','{"to":[{"address":"bob@recette.test"}]}','Plan','Bonjour','','sans_dossier')"#,[A])?;
    Ok(())
}
fn demande() -> Value {
    json!({"operation":OP,"version_attendue":1})
}
async fn envoyer(b: &Banc, id: &str, v: Value) -> Reply {
    request(
        &b.router,
        Method::POST,
        &format!("/api/v1/drafts/{id}/send"),
        Some(&b.cookie),
        v,
    )
    .await
}
async fn lire(b: &Banc) -> Reply {
    request(
        &b.router,
        Method::GET,
        &format!("/api/v1/sends/{OP}"),
        Some(&b.cookie),
        Value::Null,
    )
    .await
}
async fn attendre(b: &Banc, etat: &str) -> Reply {
    timeout(Duration::from_secs(5), async {
        loop {
            let recu = lire(b).await;
            if recu.body["etat"] == etat {
                return recu;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect(etat)
}
#[tokio::test]
async fn les_routes_d_envoi_protegent_la_boite_et_expliquent_chaque_refus() -> Result<(), Error> {
    let (b, _) = banc().await?;
    let url = format!("/api/v1/drafts/{A}/send");
    assert_eq!(
        request(&b.router, Method::POST, &url, None, demande())
            .await
            .status,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        request(
            &b.router,
            Method::GET,
            &format!("/api/v1/sends/{OP}"),
            None,
            Value::Null
        )
        .await
        .status,
        StatusCode::UNAUTHORIZED
    );
    assert_error(lire(&b).await, StatusCode::NOT_FOUND, "envoi_introuvable");
    let mut mauvaise_cle = demande();
    mauvaise_cle["operation"] = json!("invalide");
    let mut champ_inconnu = demande();
    champ_inconnu["etranger"] = json!("inattendu");
    for (id, v) in [("abc", demande()), (A, mauvaise_cle), (A, champ_inconnu)] {
        assert_error(
            envoyer(&b, id, v).await,
            StatusCode::BAD_REQUEST,
            "envoi_invalide",
        );
    }
    assert_error(
        envoyer(&b, A, demande()).await,
        StatusCode::NOT_FOUND,
        "brouillon_introuvable",
    );
    creer(&b)?;
    let modifier = |sql: &str| b.app.db.writer().unwrap().execute_batch(sql).unwrap();
    assert_error(
        envoyer(&b, A, json!({"operation":OP,"version_attendue":2})).await,
        StatusCode::CONFLICT,
        "version_envoi_perimee",
    );
    for (sql, code) in [
        (
            "UPDATE drafts SET identity='autre@recette.test'",
            "identite_invalide",
        ),
        (
            "UPDATE drafts SET identity='alice@recette.test',recipients='{}'",
            "destinataires_invalides",
        ),
        (
            r#"UPDATE drafts SET recipients='{"to":[{"address":"bob@recette.test"}]}',subject=' '"#,
            "objet_vide",
        ),
    ] {
        modifier(sql);
        assert_error(
            envoyer(&b, A, demande()).await,
            StatusCode::UNPROCESSABLE_ENTITY,
            code,
        );
    }
    b.app.db.writer()?.execute("INSERT INTO draft_attachments(account_id,draft_id,id,name,media_type,size,received,location) VALUES(1,?1,'p','p','text/plain',2,1,'1/p')",[A])?;
    assert_error(
        envoyer(
            &b,
            A,
            json!({"operation":OP,"version_attendue":1,"confirmer_sans_objet":true}),
        )
        .await,
        StatusCode::UNPROCESSABLE_ENTITY,
        "pieces_indisponibles",
    );
    Ok(())
}

async fn attendre_commande<T: AsyncRead + AsyncWrite + Unpin>(
    io: &mut BufReader<T>,
    debut: &str,
    rep: &[u8],
) -> String {
    let mut ligne = String::new();
    io.read_line(&mut ligne).await.unwrap();
    assert!(
        ligne.starts_with(debut),
        "Commande SMTP attendue {debut}, reçue {ligne:?}"
    );
    io.write_all(rep).await.unwrap();
    ligne
}
// Les données de ces correspondants et leur mot de passe sont propres au banc.
async fn dialogue_smtp(serveur: TcpListener, starttls: bool, fin: &'static [u8]) {
    let mut clair = BufReader::new(serveur.accept().await.unwrap().0);
    if starttls {
        clair.write_all(b"220 banc ESMTP\r\n").await.unwrap();
        attendre_commande(&mut clair, "EHLO ", b"250-banc\r\n250 STARTTLS\r\n").await;
        attendre_commande(&mut clair, "STARTTLS\r\n", b"220 TLS\r\n").await;
    }
    let mut io = BufReader::new(tls_acceptor().accept(clair.into_inner()).await.unwrap());
    if !starttls {
        io.write_all(b"220 banc ESMTP\r\n").await.unwrap();
    }
    attendre_commande(&mut io, "EHLO ", b"250-banc\r\n250 AUTH PLAIN\r\n").await;
    let auth = attendre_commande(&mut io, "AUTH PLAIN ", b"235 ok\r\n").await;
    assert_eq!(
        auth.trim(),
        "AUTH PLAIN AGFsaWNlQHJlY2V0dGUudGVzdABzZWNyZXQtZGUtcmVjZXR0ZQ=="
    );
    attendre_commande(&mut io, "MAIL FROM:<alice@recette.test>", b"250 ok\r\n").await;
    attendre_commande(&mut io, "RCPT TO:<bob@recette.test>", b"250 ok\r\n").await;
    attendre_commande(&mut io, "DATA", b"354 allez-y\r\n").await;
    let mut lettre = String::new();
    loop {
        let mut ligne = String::new();
        io.read_line(&mut ligne).await.unwrap();
        assert!(!ligne.is_empty(), "Connexion coupée avant la fin du DATA");
        if ligne == ".\r\n" {
            break;
        }
        lettre.push_str(&ligne);
    }
    assert!(lettre.contains("Bonjour"));
    io.write_all(fin).await.unwrap();
}

#[derive(Clone, Copy)]
enum Copie {
    Deposer,
    Retrouver,
}

async fn scenario_smtp(
    tls: &str,
    fin: &'static [u8],
    attendu: &str,
    copie: Option<Copie>,
) -> Result<Vec<String>, Error> {
    let (b, imap) = banc().await?;
    let smtp = TcpListener::bind("127.0.0.1:0").await?;
    b.app.db.writer()?.execute(
        "UPDATE server_profiles SET smtp_port=?1,smtp_tls=?2",
        rusqlite::params![smtp.local_addr()?.port(), tls],
    )?;
    b.app
        .db
        .writer()?
        .execute_batch("UPDATE folders SET role='sent',remote_path='Gesendet' WHERE id=2")?;
    creer(&b)?;
    let relais = tokio::spawn(dialogue_smtp(smtp, tls == "starttls", fin));
    let resultat = envoyer(&b, A, demande()).await;
    assert_eq!(resultat.status, StatusCode::ACCEPTED);
    assert_eq!(resultat.body, json!({"id":OP,"etat":"en_attente"}));
    let mut receptions = Vec::new();
    if let Some(copie) = copie {
        let id: String =
            b.app
                .db
                .reader()?
                .query_row("SELECT message_id FROM outbox", [], |r| r.get(0))?;
        let recherche = format!("UID SEARCH HEADER Message-ID \"<{id}>\"");
        let mut dialogue = login_dialog("OK bienvenue");
        dialogue.push(ok(
            r#"SELECT "Gesendet""#,
            "* OK [UIDVALIDITY 1] valable\r\n",
        ));
        if matches!(copie, Copie::Deposer) {
            dialogue.push(ok(&recherche, "* SEARCH\r\n"));
            dialogue.push(ok(r#"APPEND "Gesendet" (\Seen)"#, ""));
        }
        dialogue.push(ok(&recherche, "* SEARCH 7\r\n"));
        dialogue.push(ok(
            r#"EXAMINE "Gesendet""#,
            "* OK [UIDVALIDITY 1] valable\r\n* OK [UIDNEXT 8] suite\r\n",
        ));
        dialogue.push(ok("UID SEARCH UID 7:7", "* SEARCH 7\r\n"));
        // Cette lettre est déjà indexée par la veille IMAP, qui peut devancer le classement.
        b.app.db.writer()?.execute_batch("INSERT INTO messages(account_id,folder_id,uidvalidity,uid,thread_id,sender_address,subject,received_at,recipients,flags,size,has_attachments,snippet)
            VALUES(1,2,1,7,'1/plan','alice@recette.test','Plan',100,'{}','[]',20,0,'Bonjour')")?;
        let (pair, mut lettres, mut annonces) = brouillons::messagerie(imap, vec![dialogue]);
        if matches!(copie, Copie::Deposer) {
            let lettre = brouillons::annonce(&mut lettres).await;
            assert!(lettre.contains(&format!("Message-ID: <{id}>")));
            receptions.push(lettre);
        }
        brouillons::annonce(&mut annonces).await;
        pair.await?;
    }
    timeout(Duration::from_secs(5), relais).await??;
    assert_eq!(attendre(&b, attendu).await.body["etat"], attendu);
    let rejoue = envoyer(&b, A, demande()).await;
    assert_eq!(rejoue.body["etat"], attendu);
    assert_eq!(
        b.app.db.reader()?.query_row(
            "SELECT NOT EXISTS (SELECT 1 FROM drafts WHERE id=?1 AND NOT deleted)",
            [A],
            |r| r.get::<_, bool>(0)
        )?,
        attendu == "classe"
    );
    Ok(receptions)
}
#[tokio::test]
async fn starttls_impose_le_chiffrement_et_classe_la_lettre_acceptee() -> Result<(), Error> {
    let lettres = scenario_smtp(
        "starttls",
        b"250 pris en charge\r\n",
        "classe",
        Some(Copie::Deposer),
    )
    .await?;
    assert_eq!(lettres.len(), 1);
    Ok(())
}
#[tokio::test]
async fn une_copie_deja_presente_ne_declenche_aucun_append() -> Result<(), Error> {
    let lettres = scenario_smtp(
        "implicit",
        b"250 pris en charge\r\n",
        "classe",
        Some(Copie::Retrouver),
    )
    .await?;
    assert!(lettres.is_empty());
    Ok(())
}
#[tokio::test]
async fn un_refus_explicite_et_une_coupure_laissent_le_brouillon() -> Result<(), Error> {
    assert!(
        scenario_smtp("implicit", b"550 refuse\r\n", "refuse", None)
            .await?
            .is_empty()
    );
    assert!(
        scenario_smtp("starttls", b"", "incertain", None)
            .await?
            .is_empty()
    );
    Ok(())
}

#[tokio::test]
async fn retrouve_ou_cree_envoyes_et_differe_la_copie_si_la_generation_change() -> Result<(), Error>
{
    use super::super::folders::{list_dialog, status};
    let mut dossiers = Vec::new();
    for creation in [false, true] {
        let (b, imap) = banc().await?;
        let smtp = TcpListener::bind("127.0.0.1:0").await?;
        b.app.db.writer()?.execute(
            "UPDATE server_profiles SET smtp_port=?1",
            [smtp.local_addr()?.port()],
        )?;
        creer(&b)?;
        let relais = tokio::spawn(dialogue_smtp(smtp, false, b"250 accepte\r\n"));
        let chemin = if creation { "Sent" } else { "Correspondance" };
        let extras = format!("* LIST (\\Sent) \"/\" \"{chemin}\"\r\n");
        let mut decouverte = list_dialog(1, 10, true, &extras);
        decouverte.push(status(chemin, 5, 1));
        let mut dialogues = Vec::new();
        if creation {
            dialogues.push(list_dialog(1, 10, false, ""));
            // Après CREATE, le classement redécouvre le dossier sur cette même connexion.
            let login = decouverte.remove(0);
            decouverte.insert(0, ok(r#"CREATE "Sent""#, ""));
            decouverte.insert(0, login);
        }
        dialogues.push(decouverte);
        let mut selection = login_dialog("OK bienvenue");
        selection.push(ok(
            &format!("SELECT \"{chemin}\""),
            "* OK [UIDVALIDITY 6] nouvelle generation\r\n",
        ));
        dialogues.push(selection);
        let (pair, _) = operations::messagerie(imap, dialogues);
        assert_eq!(envoyer(&b, A, demande()).await.status, StatusCode::ACCEPTED);
        timeout(Duration::from_secs(5), pair).await??;
        relais.await?;
        assert_eq!(lire(&b).await.body["etat"], "accepte");
        let constate = b.app.db.reader()?.query_row(
            "SELECT remote_path FROM folders WHERE account_id=1 AND role='sent'",
            [],
            |r| r.get::<_, String>(0),
        )?;
        dossiers.push(constate);
    }
    assert_eq!(dossiers, ["Correspondance", "Sent"]);
    Ok(())
}
