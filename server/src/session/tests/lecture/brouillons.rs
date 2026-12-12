use std::time::Duration;

use mail_parser::MessageParser;
use tokio::{
    io::AsyncReadExt,
    net::TcpListener,
    sync::mpsc::{self, UnboundedReceiver},
    task::JoinHandle,
    time::timeout,
};

use super::{
    operations::{Banc, banc, sans_autre_commande},
    *,
};

const BROUILLONS: &str = "/api/v1/drafts";
const A: &str = "0190a1b2-0000-7000-8000-0000000000e1";
const B: &str = "0190a1b2-0000-7000-8000-0000000000e2";
const C: &str = "0190a1b2-0000-7000-8000-0000000000e3";
pub(super) const DEPOT: &str = r#"APPEND "Brouillons" (\Draft \Seen)"#;
const PIEGE: &str = concat!(
    "<p onclick=\"x()\">Bonjour <b>Zoé</b></p><script>alert(1)</script>",
    "<ul><li>un</li></ul><ol><li>deux</li></ol>",
    "<a href=\"https://exemple.test/plan\">le plan</a>",
    "<a href=\"javascript:alert(1)\">piège</a>",
    "<blockquote>cité</blockquote><img src=\"https://exemple.test/suivi.png\">"
);

// Versions attendues que le brouillon, arrivé à sa version 2, ne peut plus accepter :
// contenu différent ou identique, version dépassée ou à venir.
const PERIMEES: [(u32, &str); 3] = [
    (1, "Plan d’hiver"),
    (0, "Plan d’automne"),
    (3, "Plan d’hiver"),
];

pub(super) fn chemin(id: &str) -> String {
    format!("{BROUILLONS}/{id}")
}

fn redaction(version: u32, objet: &str) -> Value {
    json!({
        "version_attendue": version,
        "destinataires": {
            "to": [{"address": "zoe@exemple.test", "name": "Zoé Müller"}, {"address": "zoe@"}],
            "cc": [{"address": "bob@exemple.test"}],
            "bcc": [{"address": "discret@exemple.test", "name": "Discret"}],
        },
        "objet": objet,
        "texte": "Bonjour Zoé\n\n  un   deux\tle plan",
        "html": PIEGE,
    })
}

// Attend ce que le faux serveur annonce : une lettre reçue ou la fin d’un dialogue.
// Sans annonce, le dépôt attendu n’a pas eu lieu.
pub(super) async fn annonce<T>(annonces: &mut UnboundedReceiver<T>) -> T {
    timeout(Duration::from_secs(5), annonces.recv())
        .await
        .expect("messagerie jamais sollicitée")
        .expect("faux serveur arrêté")
}

// Faux serveur IMAP qui accepte aussi le littéral d’un dépôt. Il rend chaque lettre
// reçue, puis annonce la fin de chaque dialogue.
pub(super) fn messagerie(
    listener: TcpListener,
    dialogues: Vec<Dialogue>,
) -> (
    JoinHandle<TcpListener>,
    UnboundedReceiver<String>,
    UnboundedReceiver<()>,
) {
    let (deposee, lettres) = mpsc::unbounded_channel();
    let (fini, suivi) = mpsc::unbounded_channel();
    let pair = tokio::spawn(async move {
        for echanges in dialogues {
            let socket = listener.accept().await.unwrap().0;
            let mut io = BufReader::new(tls_acceptor().accept(socket).await.unwrap());
            io.write_all(b"* OK recette\r\n").await.unwrap();
            for (attendue, reponse) in echanges {
                let mut ligne = String::new();
                io.read_line(&mut ligne).await.unwrap();
                let (etiquette, recue) = ligne.trim_end().split_once(' ').unwrap();
                let (commande, litteral) = match recue.rsplit_once(" {") {
                    Some((debut, taille)) => (debut, taille.strip_suffix('}')),
                    None => (recue, None),
                };
                assert_eq!(commande, attendue);
                if let Some(taille) = litteral {
                    io.write_all(b"+ lettre attendue\r\n").await.unwrap();
                    io.flush().await.unwrap();
                    // Le client termine sa commande après le littéral.
                    let taille: u64 = taille.parse().unwrap();
                    let mut lettre = String::new();
                    let mut suite = (&mut io).take(taille + 2);
                    suite.read_to_string(&mut lettre).await.unwrap();
                    deposee.send(lettre).unwrap();
                }
                io.write_all(reponse.replace("{tag}", etiquette).as_bytes())
                    .await
                    .unwrap();
                io.flush().await.unwrap();
            }
            let _ = fini.send(());
        }
        listener
    });
    (pair, lettres, suivi)
}

// Ouverture du dossier Brouillons, puis recherche des copies du brouillon.
pub(super) fn recherche(id: &str, trouvees: &str) -> Dialogue {
    let mut dialogue = login_dialog("OK bienvenue");
    dialogue.push(ok(r#"SELECT "Brouillons""#, ""));
    dialogue.push(ok(
        &format!("UID SEARCH HEADER X-Pli-Draft {id}"),
        &format!("* SEARCH{trouvees}\r\n"),
    ));
    dialogue
}

pub(super) fn retrait(dialogue: &mut Dialogue, lettres: &str) {
    dialogue.push(ok(
        &format!("UID STORE {lettres} +FLAGS.SILENT (\\Deleted)"),
        "",
    ));
    dialogue.push(ok(&format!("UID EXPUNGE {lettres}"), ""));
}

pub(super) fn avec_dossier(banc: &Banc) -> Result<(), Error> {
    banc.app.db.writer()?.execute_batch(
        "INSERT INTO folders(id,account_id,remote_path,role,uidvalidity,uidnext) VALUES
             (4,1,'Brouillons','drafts',7,1)",
    )?;
    Ok(())
}

impl Banc {
    pub(super) async fn enregistrer(&self, id: &str, corps: Value) -> Reply {
        request(
            &self.router,
            Method::PUT,
            &chemin(id),
            Some(&self.cookie),
            corps,
        )
        .await
    }

    async fn abandonner(&self, id: &str, cookie: Option<&str>) -> StatusCode {
        request(
            &self.router,
            Method::DELETE,
            &chemin(id),
            cookie,
            Value::Null,
        )
        .await
        .status
    }

    // Attend que le dépôt de cette version du brouillon ait une issue.
    pub(super) async fn depot(&self, id: &str) -> Value {
        let attente = async {
            loop {
                let brouillon = self.lire(&chemin(id)).await;
                if brouillon["depot"] != "en_attente" {
                    return brouillon;
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        };
        timeout(Duration::from_secs(5), attente)
            .await
            .expect("dépôt jamais conclu")
    }

    // Attend que le brouillon abandonné ait quitté la base.
    async fn disparu(&self) -> Result<(), Error> {
        let attente = async {
            loop {
                let restants: i64 = self.app.db.reader()?.query_row(
                    "SELECT count(*) FROM drafts WHERE deleted",
                    [],
                    |r| r.get(0),
                )?;
                if restants == 0 {
                    return Ok(());
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        };
        timeout(Duration::from_secs(5), attente).await?
    }

    pub(super) fn bob(&self) -> Result<String, Error> {
        let jeton = Token::generate()?;
        store::open(
            &mut *self.app.db.writer()?,
            2,
            "bob@recette.test".into(),
            &jeton,
            None,
            300,
        )?;
        Ok(format!("{COOKIE_NAME}={}", jeton.encode()))
    }
}

#[tokio::test]
async fn enregistre_assainit_relit_et_refuse_une_version_perimee() -> Result<(), Error> {
    let (banc, listener) = banc().await?;
    let (pair, _lettres, _suivi) = messagerie(listener, Vec::new());
    let cree = banc.enregistrer(A, redaction(0, "Plan d’été")).await;
    assert_eq!(cree.status, StatusCode::OK);
    assert_eq!(cree.body["id"], A);
    assert_eq!(cree.body["version"], 1);
    assert_eq!(cree.body["identite"], "alice@recette.test");
    assert_eq!(cree.body["depot"], "en_attente");
    assert_eq!(cree.body["objet"], "Plan d’été");
    assert_eq!(cree.body["texte"], "Bonjour Zoé\n\n  un   deux\tle plan");
    // L’adresse à corriger est conservée telle quelle.
    assert_eq!(
        cree.body["destinataires"],
        json!({
            "to": [{"address": "zoe@exemple.test", "name": "Zoé Müller"},
                   {"address": "zoe@", "name": null}],
            "cc": [{"address": "bob@exemple.test", "name": null}],
            "bcc": [{"address": "discret@exemple.test", "name": "Discret"}],
        })
    );
    // Listes, liens et citations restent. Scripts, images et gestionnaires partent.
    assert_eq!(
        cree.body["html"],
        concat!(
            "<p>Bonjour <b>Zoé</b></p><ul><li>un</li></ul><ol><li>deux</li></ol>",
            "<a href=\"https://exemple.test/plan\" rel=\"noopener noreferrer\">le plan</a>",
            "<a rel=\"noopener noreferrer\">piège</a><blockquote>cité</blockquote>"
        )
    );
    // Cette boîte n’annonce aucun dossier Brouillons : rien ne part vers la messagerie.
    let relu = banc.depot(A).await;
    assert_eq!(relu["depot"], "sans_dossier");
    assert_eq!(relu["version"], 1);
    assert_eq!(relu["html"], cree.body["html"]);

    let suivant = banc.enregistrer(A, redaction(1, "Plan d’automne")).await;
    assert_eq!(suivant.status, StatusCode::OK);
    assert_eq!(suivant.body["version"], 2);
    assert_eq!(suivant.body["depot"], "en_attente");
    // Une réponse perdue se rattrape en renvoyant la même demande.
    let rejeu = banc.enregistrer(A, redaction(1, "Plan d’automne")).await;
    assert_eq!(rejeu.status, StatusCode::OK);
    assert_eq!(rejeu.body["version"], 2);

    // Version dépassée : refusée, que le contenu diffère ou non, sans rien écraser.
    for (version, objet) in PERIMEES {
        let perimee = banc.enregistrer(A, redaction(version, objet)).await;
        assert_eq!(perimee.status, StatusCode::CONFLICT, "{version} {objet}");
        assert_eq!(perimee.body["code"], "brouillon_perime");
    }
    let garde = banc.lire(&chemin(A)).await;
    assert_eq!(garde["version"], 2);
    assert_eq!(garde["objet"], "Plan d’automne");

    // Sans brouillon, seule une création est acceptée.
    let inconnu = banc.enregistrer(B, redaction(1, "Autre")).await;
    assert_eq!(inconnu.status, StatusCode::NOT_FOUND);
    assert_eq!(inconnu.body["code"], "brouillon_introuvable");
    assert_eq!(banc.lire(&chemin(B)).await["code"], "brouillon_introuvable");
    assert_eq!(
        banc.abandonner(B, Some(&banc.cookie)).await,
        StatusCode::NOT_FOUND
    );
    sans_autre_commande(pair).await
}

#[tokio::test]
async fn garde_le_nom_affiche_pris_l_identite_choisie_et_le_format() -> Result<(), Error> {
    let (banc, listener) = banc().await?;
    let (_pair, _lettres, _suivi) = messagerie(listener, Vec::new());
    let nommer = |nom: &str| -> Result<(), Error> {
        banc.app.db.writer()?.execute(
            "UPDATE identities SET display_name=?1 WHERE account_id=1",
            [nom],
        )?;
        Ok(())
    };
    let champs = |reponse: &Reply| {
        (
            reponse.status,
            reponse.body["identite"].clone(),
            reponse.body["nom_identite"].clone(),
            reponse.body["format"].clone(),
            reponse.body["version"].clone(),
        )
    };
    let alice = json!("alice@recette.test");
    nommer("Alice Martin")?;
    let cree = banc.enregistrer(A, redaction(0, "Plan")).await;
    assert_eq!(
        champs(&cree),
        (
            StatusCode::OK,
            alice.clone(),
            json!("Alice Martin"),
            json!("html"),
            json!(1)
        )
    );
    // Le brouillon existant garde le nom qu’il a pris ; un nouveau prend le nouveau nom.
    nommer("Alice M.")?;
    let mut suite = redaction(1, "Plan");
    suite["identite"] = alice.clone();
    let modifie = banc.enregistrer(A, suite).await;
    assert_eq!(
        champs(&modifie),
        (
            StatusCode::OK,
            alice.clone(),
            json!("Alice Martin"),
            json!("html"),
            json!(2)
        )
    );
    let neuf = banc.enregistrer(B, redaction(0, "Autre")).await;
    assert_eq!(neuf.body["nom_identite"], "Alice M.");
    // Une copie de conflit garde l’identité de sa source et prend le format demandé.
    let mut conflit = redaction(0, "Plan");
    conflit["conflit_de"] = json!(A);
    conflit["format"] = json!("texte");
    let copie = banc.enregistrer(C, conflit).await;
    assert_eq!(
        champs(&copie),
        (
            StatusCode::OK,
            alice.clone(),
            json!("Alice Martin"),
            json!("texte"),
            json!(1)
        )
    );
    assert_eq!(copie.body["html"], "");
    // En texte, le brouillon n’a pas de HTML, et le rejeu de la demande le rend tel quel.
    let mut texte = redaction(2, "Plan");
    texte["format"] = json!("texte");
    let ecrit = banc.enregistrer(A, texte.clone()).await;
    assert_eq!(
        champs(&ecrit),
        (
            StatusCode::OK,
            alice.clone(),
            json!("Alice Martin"),
            json!("texte"),
            json!(3)
        )
    );
    assert_eq!(ecrit.body["html"], "");
    // Seul le dépôt dans la messagerie, que fait la file d’écriture, a pu avancer entre
    // les deux réponses.
    let sans_depot = |corps: &serde_json::Value| {
        let mut corps = corps.clone();
        if let Some(champs) = corps.as_object_mut() {
            champs.remove("depot");
        }
        corps
    };
    let rejeu = banc.enregistrer(A, texte).await;
    assert_eq!(
        (rejeu.status, sans_depot(&rejeu.body)),
        (StatusCode::OK, sans_depot(&ecrit.body))
    );
    // Une identité étrangère à la boîte est refusée ; une autre identité de la boîte
    // remplace celle du brouillon, avec son nom.
    let mut etrangere = redaction(3, "Plan");
    etrangere["identite"] = json!("bob@recette.test");
    let refus = banc.enregistrer(A, etrangere).await;
    assert_eq!(
        (refus.status, refus.body["code"].clone()),
        (StatusCode::UNPROCESSABLE_ENTITY, json!("identite_invalide"))
    );
    banc.app.db.writer()?.execute(
        "INSERT INTO identities(account_id,address,display_name) VALUES(1,'atelier@recette.test','Atelier')",
        [],
    )?;
    let mut atelier = redaction(3, "Plan");
    atelier["identite"] = json!("ATELIER@recette.test");
    let change = banc.enregistrer(A, atelier).await;
    assert_eq!(
        champs(&change),
        (
            StatusCode::OK,
            json!("atelier@recette.test"),
            json!("Atelier"),
            json!("html"),
            json!(4)
        )
    );
    Ok(())
}

#[tokio::test]
async fn liste_les_brouillons_du_compte_et_ne_sert_pas_ceux_d_un_autre() -> Result<(), Error> {
    let (banc, listener) = banc().await?;
    let (pair, _lettres, _suivi) = messagerie(listener, Vec::new());
    let long = "mot ".repeat(60);
    let mut second = redaction(0, "Second");
    second["texte"] = json!(long);
    assert_eq!(
        banc.enregistrer(A, redaction(0, "Premier")).await.status,
        StatusCode::OK
    );
    assert_eq!(banc.enregistrer(B, second).await.status, StatusCode::OK);
    banc.depot(A).await;
    banc.depot(B).await;
    banc.app.db.writer()?.execute(
        "UPDATE drafts SET updated_at=CASE id WHEN ?1 THEN 200 ELSE 100 END",
        [B],
    )?;
    let liste = banc.lire(BROUILLONS).await;
    let brouillons = liste["brouillons"].as_array().unwrap();
    // Le plus récemment enregistré vient d’abord, avec le début de son texte sur une ligne.
    assert_eq!(brouillons.len(), 2);
    assert_eq!(
        brouillons[0],
        json!({
            "id": B, "version": 1, "objet": "Second", "modifie": 200, "depot": "sans_dossier",
            "destinataires": banc.lire(&chemin(B)).await["destinataires"],
            "extrait": long.trim_end().chars().take(140).collect::<String>(),
        })
    );
    assert_eq!(brouillons[1]["id"], A);
    assert_eq!(brouillons[1]["extrait"], "Bonjour Zoé un deux le plan");
    assert_eq!(brouillons[1]["modifie"], 100);

    // Bob ne lit, ne remplace ni n’abandonne le brouillon d’Alice.
    let bob = banc.bob()?;
    let de_bob = |methode: Method, corps: Value| {
        let (routeur, bob) = (&banc.router, &bob);
        async move { request(routeur, methode, &chemin(A), Some(bob), corps).await }
    };
    assert_eq!(
        de_bob(Method::GET, Value::Null).await.status,
        StatusCode::NOT_FOUND
    );
    let vol = redaction(1, "Vol");
    assert_eq!(
        de_bob(Method::PUT, vol.clone()).await.status,
        StatusCode::NOT_FOUND
    );
    assert_eq!(banc.abandonner(A, Some(&bob)).await, StatusCode::NOT_FOUND);
    // Le même identifiant désigne, chez Bob, un brouillon à lui.
    let sien = de_bob(Method::PUT, redaction(0, "Carnet de Bob")).await;
    assert_eq!(sien.status, StatusCode::OK);
    assert_eq!(sien.body["identite"], "bob@recette.test");
    let liste_de_bob = request(
        &banc.router,
        Method::GET,
        BROUILLONS,
        Some(&bob),
        Value::Null,
    );
    let liste_de_bob = liste_de_bob.await.body;
    assert_eq!(liste_de_bob["brouillons"].as_array().unwrap().len(), 1);
    assert_eq!(liste_de_bob["brouillons"][0]["objet"], "Carnet de Bob");
    assert_eq!(banc.lire(&chemin(A)).await["objet"], "Premier");

    // Sans session, rien n’est servi ni modifié.
    for (methode, url) in [
        (Method::GET, BROUILLONS.to_owned()),
        (Method::GET, chemin(A)),
        (Method::PUT, chemin(A)),
        (Method::DELETE, chemin(A)),
    ] {
        let anonyme = request(&banc.router, methode, &url, None, vol.clone()).await;
        assert_eq!(anonyme.status, StatusCode::UNAUTHORIZED, "{url}");
    }

    // L’abandon retire le brouillon de la liste, puis de la base.
    assert_eq!(
        banc.abandonner(A, Some(&banc.cookie)).await,
        StatusCode::NO_CONTENT
    );
    assert_eq!(banc.lire(&chemin(A)).await["code"], "brouillon_introuvable");
    let reste = banc.lire(BROUILLONS).await;
    assert_eq!(reste["brouillons"].as_array().unwrap().len(), 1);
    assert_eq!(reste["brouillons"][0]["id"], B);
    assert_eq!(
        banc.abandonner(A, Some(&banc.cookie)).await,
        StatusCode::NOT_FOUND
    );
    banc.disparu().await?;
    let comptes: Vec<i64> = banc
        .app
        .db
        .reader()?
        .prepare("SELECT account_id FROM drafts ORDER BY account_id")?
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    assert_eq!(comptes, [1, 2]);
    sans_autre_commande(pair).await
}

#[tokio::test]
async fn refuse_une_redaction_hors_bornes_sans_rien_enregistrer() -> Result<(), Error> {
    let (banc, listener) = banc().await?;
    let (pair, _lettres, _suivi) = messagerie(listener, Vec::new());
    let plan = redaction(0, "Plan");
    let avec = |champ: &str, valeur: Value| {
        let mut corps = plan.clone();
        *corps.pointer_mut(champ).unwrap() = valeur;
        corps
    };
    let longue = |taille: usize| json!("é".repeat(taille));
    for (champ, valeur) in [
        ("/objet", json!("Plan\r\nBcc: intrus@exemple.test")),
        ("/objet", longue(999)),
        ("/destinataires/to/0/address", json!("zoe@exemple.test\n")),
        ("/destinataires/to/0/address", longue(321)),
        ("/destinataires/to/0/name", json!("Zoé\u{7}")),
        ("/destinataires/to/0/name", longue(201)),
        ("/destinataires/cc/0/address", longue(321)),
        ("/destinataires/bcc/0/name", longue(201)),
    ] {
        let refusee = banc.enregistrer(A, avec(champ, valeur.clone())).await;
        assert_eq!(refusee.status, StatusCode::BAD_REQUEST, "{champ} {valeur}");
        assert_eq!(refusee.body["code"], "brouillon_invalide");
    }
    for id in ["brouillon", &A[1..], "0190a1b2x0000-7000-8000-0000000000e1"] {
        let refusee = banc.enregistrer(id, plan.clone()).await;
        assert_eq!(refusee.status, StatusCode::BAD_REQUEST, "{id}");
        assert_eq!(refusee.body["code"], "brouillon_invalide");
    }
    for corps in [
        json!({"objet": "Plan"}),
        avec("/version_attendue", json!(-1)),
        avec("/destinataires/to", json!("zoe@exemple.test")),
    ] {
        let refusee = banc.enregistrer(A, corps.clone()).await;
        assert_eq!(refusee.status, StatusCode::UNPROCESSABLE_ENTITY, "{corps}");
        assert_eq!(refusee.body["code"], "brouillon_invalide");
    }
    assert_eq!(banc.lire(BROUILLONS).await, json!({"brouillons": []}));

    // Aux bornes exactes, la rédaction est acceptée.
    let mut pleine = avec("/objet", longue(998));
    pleine["destinataires"] = json!({"to": [{"address": longue(320), "name": longue(200)}]});
    let acceptee = banc.enregistrer(A, pleine).await;
    assert_eq!(acceptee.status, StatusCode::OK);
    assert_eq!(
        acceptee.body["destinataires"],
        json!({"to": [{"address": longue(320), "name": longue(200)}], "cc": [], "bcc": []})
    );
    sans_autre_commande(pair).await
}

#[tokio::test]
async fn depose_chaque_version_puis_retire_les_copies_qu_elle_remplace() -> Result<(), Error> {
    let (banc, listener) = banc().await?;
    avec_dossier(&banc)?;
    let mut premier = recherche(A, "");
    premier.push(ok(DEPOT, ""));
    let mut deuxieme = recherche(A, " 4 9");
    deuxieme.push(ok(DEPOT, ""));
    retrait(&mut deuxieme, "4,9");
    let mut abandon = recherche(A, " 12");
    retrait(&mut abandon, "12");
    let (pair, mut lettres, _suivi) = messagerie(listener, vec![premier, deuxieme, abandon]);

    let cree = banc.enregistrer(A, redaction(0, "Plan d’été")).await;
    assert_eq!(cree.body["depot"], "en_attente");
    assert_eq!(banc.depot(A).await["depot"], "depose");
    let source = annonce(&mut lettres).await;
    // La lettre est entière : elle finit sur la clôture de ses deux corps.
    assert!(source.ends_with("--\r\n\r\n"), "{source}");
    let lettre = MessageParser::default().parse(&source).unwrap();
    assert_eq!(lettre.subject(), Some("Plan d’été"));
    assert_eq!(
        lettre
            .headers()
            .value("X-Pli-Draft")
            .and_then(|v| v.as_text()),
        Some(A)
    );
    let adresses = |champ: Option<mail_parser::AddressList<'_>>| -> Vec<String> {
        champ
            .unwrap()
            .mailboxes()
            .map(|boite| boite.address().unwrap().to_owned())
            .collect()
    };
    assert_eq!(adresses(lettre.from()), ["alice@recette.test"]);
    assert_eq!(adresses(lettre.to()), ["zoe@exemple.test"]);
    assert_eq!(adresses(lettre.cc()), ["bob@exemple.test"]);
    assert_eq!(adresses(lettre.bcc()), ["discret@exemple.test"]);
    // Le courrier écrit ses fins de ligne en CRLF.
    assert_eq!(
        lettre.body_text(0).as_deref(),
        Some("Bonjour Zoé\r\n\r\n  un   deux\tle plan")
    );
    assert_eq!(lettre.body_html(0).as_deref(), cree.body["html"].as_str());

    // La version suivante prend la place des copies trouvées, quel que soit leur nombre.
    let suivant = banc.enregistrer(A, redaction(1, "Plan d’automne")).await;
    assert_eq!(suivant.body["depot"], "en_attente");
    assert_eq!(banc.depot(A).await["depot"], "depose");
    let source = annonce(&mut lettres).await;
    let lettre = MessageParser::default().parse(&source).unwrap();
    assert_eq!(lettre.subject(), Some("Plan d’automne"));

    // L’abandon retire la copie de la messagerie, puis le brouillon de la base.
    assert_eq!(
        banc.abandonner(A, Some(&banc.cookie)).await,
        StatusCode::NO_CONTENT
    );
    banc.disparu().await?;
    let restants: i64 =
        banc.app
            .db
            .reader()?
            .query_row("SELECT count(*) FROM drafts", [], |r| r.get(0))?;
    assert_eq!(restants, 0);
    assert!(lettres.try_recv().is_err());
    sans_autre_commande(pair).await
}

#[tokio::test]
async fn un_refus_de_la_messagerie_laisse_le_brouillon_enregistre() -> Result<(), Error> {
    let (banc, listener) = banc().await?;
    avec_dossier(&banc)?;
    let mut dossier_refuse = login_dialog("OK bienvenue");
    dossier_refuse.push((
        r#"SELECT "Brouillons""#.into(),
        "{tag} NO introuvable\r\n".into(),
    ));
    let mut depot_refuse = recherche(A, " 4");
    depot_refuse.push((DEPOT.into(), "{tag} NO [OVERQUOTA] plein\r\n".into()));
    // Sans effacement ciblé, l’ancienne copie reste marquée supprimée.
    let mut sans_effacement = recherche(A, " 4");
    sans_effacement.push(ok(DEPOT, ""));
    sans_effacement.push(ok("UID STORE 4 +FLAGS.SILENT (\\Deleted)", ""));
    sans_effacement.push(("UID EXPUNGE 4".into(), "{tag} BAD inconnue\r\n".into()));
    let (pair, mut lettres, _suivi) = messagerie(
        listener,
        vec![dossier_refuse, depot_refuse, sans_effacement],
    );
    for (version, issue) in [(0, "refuse"), (1, "refuse"), (2, "depose")] {
        let enregistre = banc.enregistrer(A, redaction(version, "Plan")).await;
        assert_eq!(enregistre.status, StatusCode::OK, "{version}");
        let conclu = banc.depot(A).await;
        assert_eq!(conclu["depot"], issue, "{version}");
        // Le texte enregistré ne dépend pas de la messagerie.
        assert_eq!(conclu["version"], version + 1);
        assert_eq!(conclu["objet"], "Plan");
    }
    annonce(&mut lettres).await;
    annonce(&mut lettres).await;
    assert!(lettres.try_recv().is_err());
    sans_autre_commande(pair).await
}

#[tokio::test]
async fn une_panne_garde_le_depot_en_attente_jusqu_au_reveil_suivant() -> Result<(), Error> {
    let (banc, listener) = banc().await?;
    avec_dossier(&banc)?;
    // La connexion tombe après le dépôt, avant le retrait de l’ancienne copie.
    let mut coupure = recherche(A, " 4");
    coupure.push(ok(DEPOT, ""));
    let mut reprise = recherche(A, " 4 13");
    reprise.push(ok(DEPOT, ""));
    retrait(&mut reprise, "4,13");
    let (pair, mut lettres, mut suivi) = messagerie(
        listener,
        vec![
            login_dialog("NO [UNAVAILABLE] hors service"),
            coupure,
            reprise,
        ],
    );
    let enregistrer = |version: u32, objet: &'static str| {
        let banc = &banc;
        async move {
            let reponse = banc.enregistrer(A, redaction(version, objet)).await;
            assert_eq!(reponse.status, StatusCode::OK, "{objet}");
        }
    };
    enregistrer(0, "Plan").await;
    annonce(&mut suivi).await;
    assert_eq!(banc.lire(&chemin(A)).await["depot"], "en_attente");
    // Chaque enregistrement réveille le dépôt, qui reprend la dernière version.
    enregistrer(1, "Plan B").await;
    annonce(&mut suivi).await;
    assert_eq!(banc.lire(&chemin(A)).await["depot"], "en_attente");
    // Le rejeu de la même demande suffit à relancer le dépôt resté en panne.
    enregistrer(1, "Plan B").await;
    assert_eq!(banc.depot(A).await["depot"], "depose");
    sans_autre_commande(pair).await?;
    let objets = [lettres.try_recv(), lettres.try_recv()].map(|source| {
        let source = source.unwrap();
        let lettre = MessageParser::default().parse(&source).unwrap();
        lettre.subject().unwrap().to_owned()
    });
    assert_eq!(objets, ["Plan B", "Plan B"]);
    Ok(())
}
