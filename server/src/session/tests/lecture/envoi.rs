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
async fn attendre_valeur(b: &Banc, champ: &str, valeur: &str) -> Reply {
    timeout(Duration::from_secs(5), async {
        loop {
            let recu = lire(b).await;
            if recu.body.pointer(champ) == Some(&json!(valeur)) {
                return recu;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect(valeur)
}
async fn attendre(b: &Banc, etat: &str) -> Reply {
    attendre_valeur(b, "/etat", etat).await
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
    // Une échéance vient avec un fuseau IANA, et un fuseau avec une échéance.
    let programme = |echeance: Value, fuseau: Value| json!({"operation":OP,"version_attendue":1,"echeance":echeance,"fuseau":fuseau});
    for (id, v) in [
        ("abc", demande()),
        (A, mauvaise_cle),
        (A, champ_inconnu),
        (A, programme(json!(4_102_444_800_i64), Value::Null)),
        (A, programme(Value::Null, json!("Europe/Paris"))),
        (
            A,
            programme(json!(4_102_444_800_i64), json!("Europe/Paris;")),
        ),
        (A, programme(json!("demain"), json!("Europe/Paris"))),
    ] {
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
    // Une échéance passée (ici le 1er janvier 2000) est refusée avant même la lecture du
    // brouillon.
    assert_error(
        envoyer(&b, A, programme(json!(946_684_800), json!("Europe/Paris"))).await,
        StatusCode::UNPROCESSABLE_ENTITY,
        "echeance_invalide",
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
    // La demande peut aussi sortir le fil de la pile : elle n’est refusée que pour ses pièces.
    assert_error(
        envoyer(
            &b,
            A,
            json!({"operation":OP,"version_attendue":1,"confirmer_sans_objet":true,"sortir_de_la_pile":true}),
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

/// Pas du relais simulé : le début de la commande attendue, puis la réponse.
type Pas = (&'static str, &'static [u8]);
// Les données de ces correspondants et leur mot de passe sont propres au banc.
const EHLO: Pas = ("EHLO ", b"250-banc\r\n250-8BITMIME\r\n250 AUTH PLAIN\r\n");
const AUTH: Pas = (
    "AUTH PLAIN AGFsaWNlQHJlY2V0dGUudGVzdABzZWNyZXQtZGUtcmVjZXR0ZQ==\r\n",
    b"235 ok\r\n",
);
const MAIL: Pas = ("MAIL FROM:<alice@recette.test>\r\n", b"250 ok\r\n");
const RCPT: Pas = ("RCPT TO:<bob@recette.test>\r\n", b"250 ok\r\n");
const DATA: Pas = ("DATA\r\n", b"354 allez-y\r\n");
/// Le relais coupe la connexion sans répondre.
const COUPURE: &[u8] = b"";

// Soumission d’une lettre à Bob, conclue par la réponse du relais à la lettre.
fn lettre_pour_bob(fin: &'static [u8]) -> Vec<Pas> {
    vec![EHLO, AUTH, MAIL, RCPT, DATA, ("", fin)]
}

// Après un 354, la commande est la lettre entière, jusqu’au point final.
async fn lire_commande<T: AsyncRead + Unpin>(io: &mut BufReader<T>, lettre: bool) -> String {
    let mut commande = String::new();
    loop {
        let lu = io.read_line(&mut commande).await.unwrap();
        assert_ne!(
            lu,
            usize::MIN,
            "Connexion coupée en pleine commande {commande:?}"
        );
        if !lettre || commande.ends_with("\r\n.\r\n") {
            return commande;
        }
    }
}

// Relais SMTP simulé. Chaque pas attend une commande qui commence par son début et y
// répond ; une réponse vide coupe la connexion sans répondre. Il rend son écoute et les
// commandes reçues.
async fn relais(serveur: TcpListener, starttls: bool, pas: Vec<Pas>) -> (TcpListener, Vec<String>) {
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
    let mut recues = Vec::new();
    let mut lettre = false;
    for (debut, reponse) in pas {
        let commande = lire_commande(&mut io, lettre).await;
        assert!(
            commande.starts_with(debut),
            "Commande SMTP attendue {debut}, reçue {commande:?}"
        );
        recues.push(commande);
        if reponse.is_empty() {
            break;
        }
        io.write_all(reponse).await.unwrap();
        lettre = reponse.starts_with(b"354");
    }
    (serveur, recues)
}

// Banc dont le relais écoute sur un port local et dont le dossier Envoyés est « Gesendet ».
async fn banc_smtp(tls: &str) -> Result<(Banc, TcpListener, TcpListener), Error> {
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
    Ok((b, imap, smtp))
}

fn message_id(b: &Banc) -> Result<String, Error> {
    Ok(b.app
        .db
        .reader()?
        .query_row("SELECT message_id FROM outbox", [], |r| r.get(0))?)
}

fn brouillon_present(b: &Banc) -> Result<bool, Error> {
    Ok(b.app.db.reader()?.query_row(
        "SELECT EXISTS (SELECT 1 FROM drafts WHERE id=?1 AND NOT deleted)",
        [A],
        |r| r.get(0),
    )?)
}

// Aucune autre soumission n’arrive au relais.
async fn sans_autre_soumission(ecoute: TcpListener) {
    assert!(
        timeout(Duration::from_millis(200), ecoute.accept())
            .await
            .is_err()
    );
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
    let (b, imap, smtp) = banc_smtp(tls).await?;
    let relais = tokio::spawn(relais(smtp, tls == "starttls", lettre_pour_bob(fin)));
    let resultat = envoyer(&b, A, demande()).await;
    assert_eq!(resultat.status, StatusCode::ACCEPTED);
    assert_eq!(resultat.body, json!({"id":OP,"etat":"en_attente"}));
    let mut receptions = Vec::new();
    if let Some(copie) = copie {
        let id = message_id(&b)?;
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
    let (_, recues) = timeout(Duration::from_secs(5), relais).await??;
    assert!(recues[5].contains("Bonjour"));
    assert_eq!(attendre(&b, attendu).await.body["etat"], attendu);
    let rejoue = envoyer(&b, A, demande()).await;
    assert_eq!(rejoue.body["etat"], attendu);
    assert_eq!(brouillon_present(&b)?, attendu != "classe");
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
        let relais = tokio::spawn(relais(smtp, false, lettre_pour_bob(b"250 accepte\r\n")));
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

#[tokio::test]
async fn chaque_refus_du_relais_est_classe_et_rend_le_brouillon_sans_autre_soumission()
-> Result<(), Error> {
    for (pas, etat, echec) in [
        (
            vec![EHLO, (AUTH.0, b"535 identifiants refuses\r\n".as_slice())],
            "refuse",
            Some("identification"),
        ),
        (
            vec![EHLO, AUTH, MAIL, (RCPT.0, b"550 boite inconnue\r\n")],
            "refuse",
            Some("destinataire"),
        ),
        (
            lettre_pour_bob(b"552 lettre trop grande\r\n"),
            "refuse",
            Some("taille"),
        ),
        (
            lettre_pour_bob(b"554 lettre refusee\r\n"),
            "refuse",
            Some("definitive"),
        ),
        (
            vec![EHLO, AUTH, (MAIL.0, b"421 relais occupe\r\n")],
            "en_attente",
            Some("temporaire"),
        ),
        (
            vec![EHLO, AUTH, MAIL, (RCPT.0, COUPURE)],
            "en_attente",
            Some("temporaire"),
        ),
        (lettre_pour_bob(COUPURE), "incertain", None),
    ] {
        let (b, _imap, smtp) = banc_smtp("implicit").await?;
        let relais = tokio::spawn(relais(smtp, false, pas));
        assert_eq!(envoyer(&b, A, demande()).await.status, StatusCode::ACCEPTED);
        let (ecoute, _) = timeout(Duration::from_secs(5), relais).await??;
        let recu = match echec {
            Some(echec) => attendre_valeur(&b, "/echec", echec).await,
            None => attendre(&b, etat).await,
        };
        assert_eq!(recu.body["etat"], etat, "{echec:?}");
        assert_eq!(
            recu.body["prochain_essai"].is_i64(),
            etat == "en_attente",
            "{echec:?}"
        );
        assert!(brouillon_present(&b)?);
        sans_autre_soumission(ecoute).await;
    }
    Ok(())
}

#[tokio::test]
async fn trois_destinataires_dont_un_refuse_gardent_chacun_la_reponse_du_relais()
-> Result<(), Error> {
    let (b, _imap, smtp) = banc_smtp("implicit").await?;
    b.app.db.writer()?.execute_batch(
        r#"UPDATE drafts SET recipients='{"to":[{"address":"bob@recette.test"},{"address":"carole@recette.test"}],"cc":[{"address":"dave@recette.test"}]}'"#,
    )?;
    let pas = vec![
        EHLO,
        AUTH,
        MAIL,
        RCPT,
        (
            "RCPT TO:<carole@recette.test>\r\n",
            b"550 boite inconnue\r\n".as_slice(),
        ),
        ("RCPT TO:<dave@recette.test>\r\n", b"250 ok\r\n"),
        DATA,
        ("", b"250 pris en charge\r\n"),
    ];
    let relais = tokio::spawn(relais(smtp, false, pas));
    assert_eq!(envoyer(&b, A, demande()).await.status, StatusCode::ACCEPTED);
    let (ecoute, recues) = timeout(Duration::from_secs(5), relais).await??;
    assert!(recues[7].contains("Bonjour"));
    let recu = attendre(&b, "accepte").await.body;
    assert_eq!(
        recu["destinataires"],
        json!([
            {"adresse":"bob@recette.test","code":250,"texte":"ok"},
            {"adresse":"carole@recette.test","code":550,"texte":"boite inconnue"},
            {"adresse":"dave@recette.test","code":250,"texte":"ok"},
        ])
    );
    assert!(recu.get("echec").is_none());
    sans_autre_soumission(ecoute).await;
    Ok(())
}

#[tokio::test]
async fn une_lettre_retrouvee_dans_envoyes_passe_a_acceptee_sans_action() -> Result<(), Error> {
    let (b, imap, smtp) = banc_smtp("implicit").await?;
    let relais = tokio::spawn(relais(smtp, false, lettre_pour_bob(COUPURE)));
    assert_eq!(envoyer(&b, A, demande()).await.status, StatusCode::ACCEPTED);
    let (ecoute, _) = timeout(Duration::from_secs(5), relais).await??;
    let recherche = format!("UID SEARCH HEADER Message-ID \"<{}>\"", message_id(&b)?);
    // La messagerie ne classe la lettre dans Envoyés qu’après la première recherche.
    let verification = |trouvees: &str| {
        let mut dialogue = login_dialog("OK bienvenue");
        dialogue.push(ok(
            r#"EXAMINE "Gesendet""#,
            "* OK [UIDVALIDITY 1] valable\r\n",
        ));
        dialogue.push(ok(&recherche, &format!("* SEARCH{trouvees}\r\n")));
        dialogue
    };
    let mut classement = login_dialog("OK bienvenue");
    classement.push(ok(
        r#"SELECT "Gesendet""#,
        "* OK [UIDVALIDITY 1] valable\r\n",
    ));
    classement.push(ok(&recherche, "* SEARCH 7\r\n"));
    classement.push(ok(
        r#"EXAMINE "Gesendet""#,
        "* OK [UIDVALIDITY 1] valable\r\n* OK [UIDNEXT 8] suite\r\n",
    ));
    classement.push(ok("UID SEARCH UID 7:7", "* SEARCH 7\r\n"));
    b.app.db.writer()?.execute_batch("INSERT INTO messages(account_id,folder_id,uidvalidity,uid,thread_id,sender_address,subject,received_at,recipients,flags,size,has_attachments,snippet)
        VALUES(1,2,1,7,'1/plan','alice@recette.test','Plan',100,'{}','[]',20,0,'Bonjour')")?;
    // Cette messagerie attend sans limite la connexion suivante : la seconde recherche
    // ne vient qu’après la réserve de cinq secondes.
    let (pair, _, mut suivi) =
        brouillons::messagerie(imap, vec![verification(""), verification(" 7"), classement]);
    brouillons::annonce(&mut suivi).await;
    assert_eq!(lire(&b).await.body["etat"], "incertain");
    // La file est au repos. Une fois la réserve de cinq secondes passée, chaque
    // lecture du reçu relance la recherche.
    tokio::time::sleep(Duration::from_secs(6)).await;
    assert_eq!(attendre(&b, "classe").await.body["etat"], "classe");
    timeout(Duration::from_secs(5), pair).await??;
    assert!(!brouillon_present(&b)?);
    sans_autre_soumission(ecoute).await;
    Ok(())
}

#[tokio::test]
async fn un_envoi_a_verifier_se_confirme_ou_repart_sur_demande() -> Result<(), Error> {
    let (b, imap, smtp) = banc_smtp("implicit").await?;
    // Messagerie injoignable : la recherche dans Envoyés échoue aussitôt.
    drop(imap);
    let decider = |action: &str, cookie: Option<&str>| {
        let url = format!("/api/v1/sends/{OP}/{action}");
        let cookie = cookie.map(str::to_owned);
        let router = b.router.clone();
        async move { request(&router, Method::POST, &url, cookie.as_deref(), Value::Null).await }
    };
    for action in ["confirm", "retry"] {
        assert_eq!(decider(action, None).await.status, StatusCode::UNAUTHORIZED);
        assert_error(
            decider(action, Some(&b.cookie)).await,
            StatusCode::NOT_FOUND,
            "envoi_introuvable",
        );
    }
    let premier = tokio::spawn(relais(smtp, false, lettre_pour_bob(COUPURE)));
    assert_eq!(envoyer(&b, A, demande()).await.status, StatusCode::ACCEPTED);
    let (ecoute, premieres) = timeout(Duration::from_secs(5), premier).await??;
    attendre(&b, "incertain").await;
    // Une décision inconnue ne touche pas l’envoi.
    assert_error(
        decider("abandonner", Some(&b.cookie)).await,
        StatusCode::NOT_FOUND,
        "envoi_introuvable",
    );
    assert_eq!(lire(&b).await.body["etat"], "incertain");
    let second = tokio::spawn(relais(ecoute, false, lettre_pour_bob(COUPURE)));
    let renvoi = decider("retry", Some(&b.cookie)).await;
    assert_eq!(renvoi.status, StatusCode::OK);
    assert_eq!(renvoi.body, json!({"id":OP,"etat":"en_attente"}));
    let (ecoute, secondes) = timeout(Duration::from_secs(5), second).await??;
    // Le renvoi garde le Message-ID : le destinataire reconnaît un éventuel double.
    let entete = |lettre: &str| {
        lettre
            .lines()
            .find(|l| l.starts_with("Message-ID:"))
            .map(str::to_owned)
    };
    assert!(entete(&premieres[5]).is_some());
    assert_eq!(entete(&premieres[5]), entete(&secondes[5]));
    attendre(&b, "incertain").await;
    let confirme = decider("confirm", Some(&b.cookie)).await;
    assert_eq!(confirme.status, StatusCode::OK);
    assert_eq!(confirme.body["etat"], "accepte");
    // Un envoi qui n’est plus à vérifier ne repart pas.
    assert_eq!(
        decider("retry", Some(&b.cookie)).await.body["etat"],
        "accepte"
    );
    let liste = "/api/v1/sends";
    assert_eq!(
        request(&b.router, Method::GET, liste, None, Value::Null)
            .await
            .status,
        StatusCode::UNAUTHORIZED
    );
    let envois = request(&b.router, Method::GET, liste, Some(&b.cookie), Value::Null)
        .await
        .body;
    assert_eq!(envois["envois"].as_array().map(Vec::len), Some(1));
    let envoi = &envois["envois"][0];
    assert_eq!(
        (
            &envoi["id"],
            &envoi["etat"],
            &envoi["objet"],
            &envoi["adresses"]
        ),
        (
            &json!(OP),
            &json!("accepte"),
            &json!("Plan"),
            &json!(["bob@recette.test"])
        )
    );
    assert_eq!(
        envoi["destinataires"],
        json!([{"adresse":"bob@recette.test","code":250,"texte":"ok"}])
    );
    assert!(envoi["date"].as_i64() > Some(1_700_000_000));
    sans_autre_soumission(ecoute).await;
    Ok(())
}

async fn annuler(b: &Banc, cookie: Option<&str>, op: &str) -> Reply {
    request(
        &b.router,
        Method::POST,
        &format!("/api/v1/sends/{op}/cancel"),
        cookie,
        Value::Null,
    )
    .await
}

fn horloge(b: &Banc) -> Result<i64, Error> {
    Ok(b.app
        .db
        .reader()?
        .query_row("SELECT unixepoch()", [], |r| r.get(0))?)
}

fn programme(echeance: i64) -> Value {
    json!({"operation":OP,"version_attendue":1,"echeance":echeance,"fuseau":"Europe/Paris"})
}

#[tokio::test]
async fn un_envoi_programme_part_a_son_echeance_sans_autre_reveil() -> Result<(), Error> {
    let (b, _imap, smtp) = banc_smtp("implicit").await?;
    let echeance = horloge(&b)? + 3;
    let reponse = envoyer(&b, A, programme(echeance)).await;
    assert_eq!(reponse.status, StatusCode::ACCEPTED);
    assert_eq!(
        reponse.body,
        json!({"id":OP,"etat":"en_attente","echeance":echeance,"fuseau":"Europe/Paris"})
    );
    // Rien ne part avant l’échéance, puis la file se réveille d’elle-même à l’heure dite.
    assert!(
        timeout(Duration::from_millis(1500), smtp.accept())
            .await
            .is_err()
    );
    let relais = tokio::spawn(relais(
        smtp,
        false,
        lettre_pour_bob(b"250 pris en charge\r\n"),
    ));
    let (_, recues) = timeout(Duration::from_secs(8), relais).await??;
    assert!(recues[5].contains("Bonjour"));
    assert_eq!(attendre(&b, "accepte").await.body["fuseau"], "Europe/Paris");
    Ok(())
}

#[tokio::test]
async fn une_annulation_avant_l_echeance_empeche_toute_soumission() -> Result<(), Error> {
    let (b, _imap, smtp) = banc_smtp("implicit").await?;
    let cookie = Some(b.cookie.as_str());
    assert_eq!(annuler(&b, None, OP).await.status, StatusCode::UNAUTHORIZED);
    assert_error(
        annuler(&b, cookie, OP).await,
        StatusCode::NOT_FOUND,
        "envoi_introuvable",
    );
    let echeance = horloge(&b)? + 2;
    assert_eq!(
        envoyer(&b, A, programme(echeance)).await.status,
        StatusCode::ACCEPTED
    );
    let annule = annuler(&b, cookie, OP).await;
    assert_eq!(annule.status, StatusCode::OK);
    assert_eq!(
        annule.body,
        json!({"id":OP,"etat":"annule","fuseau":"Europe/Paris"})
    );
    // L’échéance passe sans aucune connexion au relais, et le brouillon reste.
    assert!(
        timeout(Duration::from_secs(4), smtp.accept())
            .await
            .is_err()
    );
    assert_eq!(lire(&b).await.body["etat"], "annule");
    assert_eq!(annuler(&b, cookie, OP).await.body["etat"], "annule");
    assert!(brouillon_present(&b)?);
    // Une lettre déjà partie ne s’annule plus : la réponse le dit.
    b.app
        .db
        .writer()?
        .execute_batch("UPDATE outbox SET state='accepte',cancelled_at=NULL")?;
    assert_error(
        annuler(&b, cookie, OP).await,
        StatusCode::CONFLICT,
        "annulation_impossible",
    );
    assert_eq!(lire(&b).await.body["etat"], "accepte");
    Ok(())
}

#[tokio::test]
async fn accepte_une_lettre_chiffree_plus_lourde_qu_une_demande_ordinaire() -> Result<(), Error> {
    let (b, _) = banc().await?;
    creer(&b)?;
    // Une entité qui n’est ni signée ni chiffrée est refusée avant toute mise en file.
    assert_error(
        envoyer(
            &b,
            A,
            json!({"operation":OP,"version_attendue":1,
                   "corps_pgp":"Content-Type: text/plain\r\n\r\nEn clair\r\n"}),
        )
        .await,
        StatusCode::UNPROCESSABLE_ENTITY,
        "corps_pgp_invalide",
    );
    // Plus de trois mégaoctets d’armure : au-delà de la limite ordinaire d’une requête.
    let armure = "wcBMA0secretpgpwcBMA0secretpgpwcBMA0secretpgpwcBMA0secretpgpwcBMA0secret\r\n"
        .repeat(45_000);
    let entite = format!(
        "Content-Type: multipart/encrypted; protocol=\"application/pgp-encrypted\"; boundary=\"pli\"\r\n\r\n--pli\r\nContent-Type: application/pgp-encrypted\r\n\r\nVersion: 1\r\n\r\n--pli\r\nContent-Type: application/octet-stream\r\n\r\n-----BEGIN PGP MESSAGE-----\r\n\r\n{armure}-----END PGP MESSAGE-----\r\n\r\n--pli--\r\n"
    );
    assert!(entite.len() > 3 << 20);
    let reponse = envoyer(
        &b,
        A,
        json!({"operation":OP,"version_attendue":1,"corps_pgp":entite}),
    )
    .await;
    assert_eq!(reponse.status, StatusCode::ACCEPTED);
    let mime: Vec<u8> = b
        .app
        .db
        .reader()?
        .query_row("SELECT mime FROM outbox", [], |r| r.get(0))?;
    assert!(mime.ends_with(entite.as_bytes()));
    Ok(())
}

mod installation;
