use mail_parser::MessageParser;

use super::{
    brouillons::{DEPOT, annonce, avec_dossier, chemin, messagerie, recherche, retrait},
    operations::{Banc, banc, sans_autre_commande},
    *,
};

const A: &str = "0190a1b2-0000-7000-8000-0000000000f1";
const B: &str = "0190a1b2-0000-7000-8000-0000000000f2";
const LETTRE: &str = "/api/v1/messages/1-1-3";
const BROUILLONS: &str = "/api/v1/drafts";
// Lettre reçue avec une adresse de réponse, des copies, une pièce et un contenu piégé.
const SOURCE: &str = concat!(
    "From: Noa Martin <noa@recette.test>\r\n",
    "Reply-To: \"Atelier, Réponses\" <reponses@recette.test>\r\n",
    "To: Alice <ALICE@recette.test>, Zoe Muller <zoe@exemple.test>\r\n",
    "Cc: bob@exemple.test, zoe@exemple.test, Noa <noa@recette.test>\r\n",
    "Bcc: discret@exemple.test\r\n",
    "Subject: Le jardin\r\n",
    "Date: Sat, 28 Nov 2026 10:04:00 +0100\r\n",
    "Message-ID: <jardin-2@recette.test>\r\n",
    "In-Reply-To: <jardin-1@recette.test>\r\n",
    "References: <jardin-0@recette.test> <jardin-1@recette.test>\r\n",
    "MIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=x\r\n\r\n",
    "--x\r\nContent-Type: text/html; charset=utf-8\r\n\r\n",
    "<p>Rendez-vous <b>samedi</b></p><script>alert(1)</script>",
    "<img src=\"https://images.recette.test/suivi.png\">",
    "<a href=\"javascript:alert(2)\">piège</a>\r\n",
    "--x\r\nContent-Type: application/pdf\r\n",
    "Content-Disposition: attachment; filename=plan.pdf\r\n",
    "Content-Transfer-Encoding: base64\r\n\r\nUERG\r\n--x--\r\n"
);
const CITATION: &str = concat!(
    "<p><br></p><p>Le 28 novembre 2026 à 10:04, ",
    "Noa Martin &lt;noa@recette.test&gt; a écrit :</p>",
    "<blockquote><p>Rendez-vous <b>samedi</b></p>",
    "<a rel=\"noopener noreferrer\">piège</a></blockquote>"
);

// La messagerie rend la lettre d’origine, relue sans être marquée.
fn relecture(lettres: &str) -> Dialogue {
    let mut dialogue = selection("EXAMINE", 1);
    dialogue.push(ok("UID FETCH 3 (UID BODY.PEEK[])", lettres));
    dialogue
}

fn origine() -> Dialogue {
    relecture(&format!(
        "* 3 FETCH (UID 3 BODY[] {{{}}}\r\n{SOURCE})\r\n",
        SOURCE.len()
    ))
}

impl Banc {
    async fn preparer(&self, action: &str, id: &str) -> Reply {
        self.envoyer(&format!("{LETTRE}/{action}"), json!({"id": id}))
            .await
    }

    async fn brouillons(&self) -> usize {
        self.lire(BROUILLONS).await["brouillons"]
            .as_array()
            .unwrap()
            .len()
    }
}

#[tokio::test]
async fn le_fil_associe_chaque_commande_a_son_dernier_brouillon() -> Result<(), Error> {
    let (banc, _listener) = banc().await?;
    let fil = banc.lire(FIL).await;
    let lettre = &fil[0];
    assert_eq!(lettre["id"], "1-1-3");
    assert!(lettre.get("brouillons").is_none());
    banc.app.db.writer()?.execute_batch(
        "WITH exemples(id,compte,origine,genre,version,date,supprime,conflit) AS (VALUES
          ('citation',1,'1-1-3','reply',1,99,0,NULL),
          ('ancienne',1,'1-1-3','reply',2,5,0,NULL),
          ('reponse',1,'1-1-3','reply',2,6,0,NULL),
          ('abandonnee',1,'1-1-3','reply',3,99,1,NULL),
          ('autre-lettre',1,'1-1-8','reply',2,99,0,NULL),
          ('autre-compte',2,'1-1-3','reply',2,99,0,NULL),
          ('copie',1,'1-1-3','reply-all',1,8,0,'ancienne'),
          ('avec-piece',1,'1-1-3','forward',1,9,0,NULL),
          ('avec-original',1,'1-1-3','forward',2,10,0,NULL))
         INSERT INTO drafts(account_id,id,version,identity,recipients,subject,body_text,body_html,
                            origin,kind,updated_at,deleted,conflict_of)
         SELECT compte,id,version,'alice@recette.test','{}','','','',origine,genre,date,supprime,conflit
         FROM exemples;
         INSERT INTO draft_originals VALUES(1,'avec-original',x'00');
         INSERT INTO draft_attachments(account_id,draft_id,id,name,media_type,size,received,location)
         VALUES(1,'avec-piece','fichier','plan.txt','text/plain',0,0,'fichier');",
    )?;
    assert_eq!(
        banc.lire(FIL).await[0]["brouillons"],
        json!({"reply":"reponse","reply-all":"copie","forward":"avec-piece","forward-eml":"avec-original"})
    );
    Ok(())
}

#[tokio::test]
async fn prepare_une_reponse_a_l_adresse_de_reponse_avec_ses_liens() -> Result<(), Error> {
    let (banc, listener) = banc().await?;
    let (pair, _lettres, _suivi) = messagerie(listener, vec![origine(), origine(), origine()]);
    let reponse = banc.preparer("reply", A).await;
    assert_eq!(reponse.status, StatusCode::OK);
    assert_eq!(
        reponse.body,
        json!({
            "id": A, "version": 1, "identite": "alice@recette.test", "depot": "en_attente",
            "nom_identite": "", "format": "html",
            "modifie": reponse.body["modifie"],
            "destinataires": {
                "to": [{"address": "reponses@recette.test", "name": "Atelier, Réponses"}],
                "cc": [], "bcc": [],
            },
            "objet": "Re: Le jardin",
            // La citation ne réintroduit ni script, ni image distante, ni lien actif.
            "html": CITATION,
            "texte": concat!(
                "\n\nLe 28 novembre 2026 à 10:04, Noa Martin <noa@recette.test> a écrit :",
                "\n> Rendez-vous samedi\n> piège"
            ),
            "en_reponse_a": "jardin-2@recette.test",
            "references": ["jardin-0@recette.test", "jardin-1@recette.test", "jardin-2@recette.test"],
            "origine": {"message": "1-1-3", "fil": "1/fil", "genre": "reply"},
            "pieces_reprises": [],
            "pieces": [],
        })
    );
    // Sans dossier Brouillons, la réponse reste dans Pli, où elle se relit et se liste.
    let relue = banc.depot(A).await;
    assert_eq!(relue["depot"], "sans_dossier");
    assert_eq!(relue["origine"], reponse.body["origine"]);
    assert_eq!(banc.brouillons().await, 1);

    // Une réponse perdue se rattrape en renvoyant la même demande.
    let rejeu = banc.preparer("reply", A).await;
    assert_eq!(rejeu.status, StatusCode::OK);
    assert_eq!(rejeu.body, relue);
    // Le même identifiant ne désigne pas une autre réponse.
    let autre = banc.preparer("reply-all", A).await;
    assert_eq!(autre.status, StatusCode::CONFLICT);
    assert_eq!(autre.body["code"], "brouillon_existant");
    assert_eq!(banc.lire(&chemin(A)).await, relue);
    assert_eq!(banc.brouillons().await, 1);
    sans_autre_commande(pair).await
}

#[tokio::test]
async fn prepare_une_reponse_a_tous_signee_par_l_identite_par_defaut_dans_son_format()
-> Result<(), Error> {
    let (banc, listener) = banc().await?;
    let (_pair, _lettres, _suivi) = messagerie(listener, vec![origine(), origine(), origine()]);
    banc.app.db.writer()?.execute_batch(
        "UPDATE identities SET display_name='Alice Martin',signature_text='Alice',
             signature_html='<p>Alice</p>' WHERE account_id=1;
         INSERT INTO identities(account_id,address) VALUES(1,'bob@exemple.test');
         INSERT OR REPLACE INTO compose_preferences(account_id,format,send_shortcut) VALUES(1,'text',0);",
    )?;
    let tous = banc.preparer("reply-all", A).await;
    assert_eq!(tous.status, StatusCode::OK);
    assert_eq!(
        (
            &tous.body["identite"],
            &tous.body["nom_identite"],
            &tous.body["format"],
            &tous.body["html"]
        ),
        (
            &json!("alice@recette.test"),
            &json!("Alice Martin"),
            &json!("texte"),
            &json!("")
        )
    );
    assert!(
        tous.body["texte"]
            .as_str()
            .is_some_and(|texte| texte.starts_with("\n\n-- \nAlice\n\nLe 28 novembre")),
        "{}",
        tous.body["texte"]
    );
    // Aucune identité de la boîte n’est reprise parmi les destinataires.
    assert_eq!(
        tous.body["destinataires"]["cc"],
        json!([{"address": "noa@recette.test", "name": "Noa"}])
    );
    Ok(())
}

#[tokio::test]
async fn repond_a_tous_sans_le_compte_et_transfere_avec_les_pieces() -> Result<(), Error> {
    let (banc, listener) = banc().await?;
    let (pair, _lettres, _suivi) = messagerie(listener, vec![origine(), origine(), origine()]);
    let tous = banc.preparer("reply-all", A).await;
    assert_eq!(tous.status, StatusCode::OK);
    // L’adresse du compte, les doublons et la copie cachée n’y sont pas.
    assert_eq!(
        tous.body["destinataires"],
        json!({
            "to": [{"address": "reponses@recette.test", "name": "Atelier, Réponses"},
                   {"address": "zoe@exemple.test", "name": "Zoe Muller"}],
            "cc": [{"address": "bob@exemple.test", "name": null},
                   {"address": "noa@recette.test", "name": "Noa"}],
            "bcc": [],
        })
    );
    assert_eq!(tous.body["origine"]["genre"], "reply-all");
    assert_eq!(tous.body["html"], CITATION);
    assert_eq!(tous.body["en_reponse_a"], "jardin-2@recette.test");

    let transfert = banc.preparer("forward", B).await;
    assert_eq!(transfert.status, StatusCode::OK);
    assert_eq!(
        transfert.body["destinataires"],
        json!({"to": [], "cc": [], "bcc": []})
    );
    assert_eq!(transfert.body["objet"], "Fwd: Le jardin");
    assert_eq!(transfert.body["en_reponse_a"], Value::Null);
    assert_eq!(transfert.body["references"], json!([]));
    assert_eq!(
        transfert.body["origine"],
        json!({"message": "1-1-3", "fil": "1/fil", "genre": "forward"})
    );
    assert_eq!(
        transfert.body["pieces_reprises"],
        json!([{"partie": 2, "nom": "plan.pdf", "mime": "application/pdf", "taille": 3}])
    );
    let html = transfert.body["html"].as_str().unwrap();
    assert!(
        html.starts_with(
            "<p><br></p><p>---------- Message transféré ----------<br>De : Noa Martin"
        )
    );
    assert!(
        html.ends_with("<p>Rendez-vous <b>samedi</b></p><a rel=\"noopener noreferrer\">piège</a>")
    );
    // Un transfert rejoué sous l’identifiant d’une réponse est refusé.
    let melange = banc.preparer("forward", A).await;
    assert_eq!(melange.status, StatusCode::CONFLICT);
    assert_eq!(banc.brouillons().await, 2);
    sans_autre_commande(pair).await
}

#[tokio::test]
async fn ne_prepare_rien_sans_lettre_lisible_ni_pour_un_autre_compte() -> Result<(), Error> {
    let (banc, listener) = banc().await?;
    let (pair, _lettres, _suivi) = messagerie(
        listener,
        vec![login_dialog("NO [UNAVAILABLE] hors service"), relecture("")],
    );
    let demande = |chemin: &'static str, cookie: Option<String>, corps: Value| {
        let routeur = &banc.router;
        async move { request(routeur, Method::POST, chemin, cookie.as_deref(), corps).await }
    };
    let alice = || Some(banc.cookie.clone());
    let sans_session = demande("/api/v1/messages/1-1-3/reply", None, json!({"id": A})).await;
    assert_eq!(sans_session.status, StatusCode::UNAUTHORIZED);
    for (corps, statut) in [
        (json!({"id": "brouillon"}), StatusCode::BAD_REQUEST),
        (json!({"id": &A[1..]}), StatusCode::BAD_REQUEST),
        (json!({}), StatusCode::UNPROCESSABLE_ENTITY),
    ] {
        let refusee = demande("/api/v1/messages/1-1-3/reply", alice(), corps.clone()).await;
        assert_eq!(refusee.status, statut, "{corps}");
        assert_eq!(refusee.body["code"], "brouillon_invalide");
    }
    for chemin in [
        "/api/v1/messages/1-1-99/reply",
        "/api/v1/messages/lettre/reply-all",
        "/api/v1/messages/3-1-3/forward",
    ] {
        let inconnue = demande(chemin, alice(), json!({"id": A})).await;
        assert_eq!(inconnue.status, StatusCode::NOT_FOUND, "{chemin}");
        assert_eq!(inconnue.body["code"], "courrier_introuvable");
    }
    // Bob ne répond pas à la lettre d’Alice.
    let bob = banc.bob()?;
    let etrangere = demande("/api/v1/messages/1-1-3/reply", Some(bob), json!({"id": A})).await;
    assert_eq!(etrangere.status, StatusCode::NOT_FOUND);

    // Messagerie injoignable, puis lettre disparue : aucun brouillon n’est créé.
    let panne = banc.preparer("reply", A).await;
    assert_eq!(panne.status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(panne.body["code"], "messagerie_indisponible");
    let disparue = banc.preparer("reply", A).await;
    assert_eq!(disparue.status, StatusCode::NOT_FOUND);
    assert_eq!(disparue.body["code"], "courrier_introuvable");
    assert_eq!(banc.brouillons().await, 0);
    sans_autre_commande(pair).await
}

#[tokio::test]
async fn la_reponse_deposee_porte_ses_liens_meme_apres_un_enregistrement() -> Result<(), Error> {
    let (banc, listener) = banc().await?;
    avec_dossier(&banc)?;
    let mut premier = recherche(A, "");
    premier.push(ok(DEPOT, ""));
    let mut second = recherche(A, " 4");
    second.push(ok(DEPOT, ""));
    retrait(&mut second, "4");
    let (pair, mut lettres, _suivi) = messagerie(listener, vec![origine(), premier, second]);
    let liens = |source: String| {
        let lettre = MessageParser::default().parse(&source).unwrap();
        let liste = |ids: Option<mail_parser::TextList<'_>>| -> Vec<String> {
            ids.unwrap().iter().map(str::to_owned).collect()
        };
        (
            lettre.subject().unwrap().to_owned(),
            liste(lettre.in_reply_to()),
            liste(lettre.references()),
        )
    };
    let attendus = (
        vec!["jardin-2@recette.test".to_owned()],
        vec![
            "jardin-0@recette.test".to_owned(),
            "jardin-1@recette.test".to_owned(),
            "jardin-2@recette.test".to_owned(),
        ],
    );
    let reponse = banc.preparer("reply", A).await;
    assert_eq!(reponse.status, StatusCode::OK);
    assert_eq!(banc.depot(A).await["depot"], "depose");
    let (objet, parent, fil) = liens(annonce(&mut lettres).await);
    assert_eq!(objet, "Re: Le jardin");
    assert_eq!((parent, fil), attendus);

    // L’enregistrement de la réponse écrite garde ses liens et son origine.
    let ecrite = banc
        .enregistrer(
            A,
            json!({
                "version_attendue": 1,
                "destinataires": reponse.body["destinataires"],
                "objet": "Re: Le jardin, samedi",
                "texte": "Entendu.",
                "html": "<p>Entendu.</p>",
            }),
        )
        .await;
    assert_eq!(ecrite.status, StatusCode::OK);
    assert_eq!(ecrite.body["version"], 2);
    for champ in ["en_reponse_a", "references", "origine"] {
        assert_eq!(ecrite.body[champ], reponse.body[champ], "{champ}");
    }
    assert_eq!(banc.depot(A).await["depot"], "depose");
    let (objet, parent, fil) = liens(annonce(&mut lettres).await);
    assert_eq!(objet, "Re: Le jardin, samedi");
    assert_eq!((parent, fil), attendus);
    sans_autre_commande(pair).await
}
