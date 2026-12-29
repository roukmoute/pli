mod avancee;
mod demande;
mod en_ligne;
mod extraits;
mod index;
mod perimetre;

use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Request, StatusCode, header::COOKIE},
};
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use ring::digest::{SHA256, digest};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use tower::ServiceExt;

use crate::{
    Error,
    test_support::{BOITES_DE_TEST, TestApp},
};

fn jeton(compte: u8) -> [u8; 32] {
    [compte; 32]
}

/// Boîtes d’Alice (compte 1) et de Bob (compte 2), chacune avec sa session. Les lettres
/// de Bob sont toutes antérieures à son repère : elles vont en Réception.
fn boites() -> Result<(TestApp, Router), Error> {
    let app = TestApp::new()?;
    {
        let db = app.db.writer()?;
        db.execute_batch(BOITES_DE_TEST)?;
        db.execute("UPDATE inbox_markers SET uidnext=9 WHERE account_id=2", [])?;
        for compte in [1u8, 2] {
            db.execute(
                "INSERT INTO sessions VALUES(?1,?2,unixepoch()+3600)",
                params![digest(&SHA256, &jeton(compte)).as_ref(), compte],
            )?;
        }
    }
    let router = app.router();
    Ok((app, router))
}

/// Lettre `uid` du dossier, reçue à la date `uid` × 100, écrite par Noa à Léa Rivière.
fn lettre(
    db: &Connection,
    dossier: i64,
    uid: i64,
    fil: &str,
    expediteur: &str,
    objet: &str,
) -> rusqlite::Result<usize> {
    db.execute(
        "INSERT INTO messages(account_id,folder_id,uidvalidity,uid,thread_id,sender_address,
         sender_name,subject,received_at,recipients,flags,size,has_attachments,snippet)
         VALUES((SELECT account_id FROM folders WHERE id=?1),?1,1,?2,?3,?4,'Noa',?5,?2*100,
                '{\"to\":[{\"address\":\"lea@recette.test\",\"name\":\"Léa Rivière\"}],
                  \"cc\":[],\"bcc\":[]}','[]',15,0,'Extrait '||?2)",
        params![dossier, uid, fil, expediteur, objet],
    )
}

/// Texte d’une lettre tel que son rendu le verse dans l’index.
fn texte(db: &Connection, dossier: i64, uid: i64, texte: &str) -> rusqlite::Result<usize> {
    db.execute(
        "UPDATE message_search SET body=?3 WHERE rowid=(SELECT rowid FROM messages
         WHERE folder_id=?1 AND uid=?2)",
        params![dossier, uid, texte],
    )
}

/// Paramètres d’URL d’une recherche, la saisie encodée.
fn url(saisie: &str, suite: &str) -> String {
    format!(
        "/api/v1/search?requete={}&{suite}",
        utf8_percent_encode(saisie, NON_ALPHANUMERIC)
    )
}

async fn appeler(
    router: &Router,
    url: &str,
    compte: Option<u8>,
) -> Result<(StatusCode, Value), Error> {
    let mut requete = Request::get(url);
    if let Some(id) = compte {
        requete = requete.header(
            COOKIE,
            format!("__Host-pli_session={}", hex::encode(jeton(id))),
        );
    }
    let reponse = router.clone().oneshot(requete.body(Body::empty())?).await?;
    let statut = reponse.status();
    let corps = to_bytes(reponse.into_body(), usize::MAX).await?;
    Ok((statut, serde_json::from_slice(&corps)?))
}

/// Recherche d’Alice qui doit aboutir.
async fn chercher(router: &Router, saisie: &str, suite: &str) -> Result<Value, Error> {
    let (statut, corps) = appeler(router, &url(saisie, suite), Some(1)).await?;
    assert_eq!(statut, StatusCode::OK, "{corps}");
    Ok(corps)
}

fn fils(recherche: &Value) -> Vec<&str> {
    recherche["resultats"]
        .as_array()
        .expect("liste de résultats")
        .iter()
        .map(|r| r["fil"].as_str().expect("fil du résultat"))
        .collect()
}

#[tokio::test]
async fn trouve_un_fil_par_objet_expediteur_destinataire_ou_texte() -> Result<(), Error> {
    let (app, router) = boites()?;
    {
        let db = app.db.writer()?;
        lettre(
            &db,
            1,
            1,
            "fil-objet",
            "noa@recette.test",
            "Facture de mars",
        )?;
        lettre(
            &db,
            1,
            2,
            "fil-expediteur",
            "factures@atelier.test",
            "Bonjour",
        )?;
        lettre(
            &db,
            1,
            3,
            "fil-texte",
            "noa@recette.test",
            "Nouvelles du jardin",
        )?;
        lettre(&db, 1, 4, "fil-autre", "noa@recette.test", "Rien à voir")?;
        texte(&db, 1, 3, "Votre facture est jointe.")?;
    }
    let reception = "perimetre=reception";
    let trouves = chercher(&router, "facture", reception).await?;
    assert_eq!(fils(&trouves), ["fil-texte", "fil-expediteur", "fil-objet"]);
    assert_eq!(
        trouves["resultats"][0],
        json!({
            "fil": "fil-texte", "message": "1-1-3", "objet": "Nouvelles du jardin",
            "expediteur": {"nom": "Noa", "adresse": "noa@recette.test"},
            "extrait": "Votre facture est jointe.", "date": 300, "non_lu": true, "trouvees": 1, "dossier": 1
        })
    );
    assert_eq!(trouves["compte"], 1);
    assert_eq!(trouves["requete"], "facture");
    assert_eq!(trouves["perimetre"], "reception");
    assert_eq!(trouves["sous_dossiers"], false);
    assert_eq!(trouves["inclure_tri"], false);
    assert_eq!(
        trouves["filtres"],
        json!({
            "expediteur": null, "destinataire": null, "objet": null, "texte": null,
            "piece": null, "pieces": false, "depuis": null, "avant": null
        })
    );
    assert_eq!(trouves["en_ligne"], Value::Null);
    assert_eq!(trouves["curseur_suivant"], Value::Null);
    // Les mots commencés, la casse et les accents n’y changent rien.
    let debut = chercher(&router, "  FACT  ", reception).await?;
    assert_eq!(fils(&debut), fils(&trouves));
    assert_eq!(debut["requete"], "FACT");
    assert_eq!(
        fils(&chercher(&router, "riviere", reception).await?).len(),
        4
    );
    assert_eq!(
        fils(&chercher(&router, "lea@recette.test jardin", reception).await?),
        ["fil-texte"]
    );
    // Chaque mot doit se trouver dans la lettre.
    assert!(fils(&chercher(&router, "facture mars jardin", reception).await?).is_empty());
    Ok(())
}

#[tokio::test]
async fn ne_rend_que_les_fils_du_compte_qui_cherche() -> Result<(), Error> {
    let (app, router) = boites()?;
    {
        let db = app.db.writer()?;
        lettre(
            &db,
            1,
            1,
            "fil-alice",
            "noa@recette.test",
            "Facture d’Alice",
        )?;
        // Chez Bob, seul le texte de sa lettre parle d’une facture.
        lettre(&db, 3, 1, "fil-bob", "noa@recette.test", "Bonjour Bob")?;
        texte(&db, 3, 1, "Votre facture est jointe.")?;
    }
    let alice = chercher(&router, "facture", "perimetre=reception").await?;
    assert_eq!(fils(&alice), ["fil-alice"]);
    let (statut, bob) = appeler(&router, &url("facture", "perimetre=reception"), Some(2)).await?;
    assert_eq!(statut, StatusCode::OK);
    assert_eq!(fils(&bob), ["fil-bob"]);
    assert_eq!(bob["compte"], 2);
    // Le dossier d’un autre compte reste introuvable.
    let (statut, _) = appeler(&router, &url("facture", "perimetre=dossier/3"), Some(1)).await?;
    assert_eq!(statut, StatusCode::NOT_FOUND);
    let (statut, _) = appeler(&router, &url("facture", "perimetre=reception"), None).await?;
    assert_eq!(statut, StatusCode::UNAUTHORIZED);
    Ok(())
}

#[tokio::test]
async fn montre_la_lettre_la_plus_recente_trouvee_dans_son_fil() -> Result<(), Error> {
    let (app, router) = boites()?;
    {
        let db = app.db.writer()?;
        lettre(&db, 1, 1, "fil-a", "noa@recette.test", "Devis du jardin")?;
        lettre(&db, 1, 2, "fil-a", "noa@recette.test", "Re: Autre sujet")?;
        lettre(
            &db,
            1,
            3,
            "fil-a",
            "noa@recette.test",
            "Re: Devis du jardin",
        )?;
        lettre(&db, 1, 4, "fil-a", "noa@recette.test", "Merci")?;
        db.execute(
            "UPDATE messages SET flags='[\"\\\\Seen\"]' WHERE folder_id=1 AND uid=3",
            [],
        )?;
    }
    let trouves = chercher(&router, "devis", "perimetre=reception").await?;
    assert_eq!(fils(&trouves), ["fil-a"]);
    let resultat = &trouves["resultats"][0];
    assert_eq!(resultat["message"], "1-1-3");
    assert_eq!(resultat["date"], 300);
    assert_eq!(resultat["trouvees"], 2);
    assert_eq!(resultat["non_lu"], false);
    Ok(())
}

#[tokio::test]
async fn pagine_les_fils_par_curseur() -> Result<(), Error> {
    let (app, router) = boites()?;
    {
        let db = app.db.writer()?;
        for uid in 1..=3 {
            lettre(
                &db,
                1,
                uid,
                &format!("fil-{uid}"),
                "noa@recette.test",
                "Relevé",
            )?;
        }
    }
    let premiere = chercher(&router, "releve", "perimetre=reception&taille=2").await?;
    assert_eq!(fils(&premiere), ["fil-3", "fil-2"]);
    let curseur = premiere["curseur_suivant"].as_str().expect("page suivante");
    let suite = format!("perimetre=reception&taille=2&curseur={curseur}");
    let seconde = chercher(&router, "releve", &suite).await?;
    assert_eq!(fils(&seconde), ["fil-1"]);
    assert_eq!(seconde["curseur_suivant"], Value::Null);
    // Une page pleine sans suite n’annonce aucun curseur.
    let pleine = chercher(&router, "releve", "perimetre=reception&taille=3").await?;
    assert_eq!(fils(&pleine).len(), 3);
    assert_eq!(pleine["curseur_suivant"], Value::Null);
    // Le curseur ne vaut que pour la même recherche, du même compte.
    for (saisie, autre, compte) in [
        ("relev", suite.clone(), 1),
        ("releve", suite.replace("reception", "flux"), 1),
        ("releve", format!("{suite}&inclure_tri=1"), 1),
        ("releve", suite.clone(), 2),
        ("releve", "perimetre=reception&curseur=zz".into(), 1),
        ("releve", "perimetre=reception&curseur=7b7d".into(), 1),
    ] {
        let (statut, _) = appeler(&router, &url(saisie, &autre), Some(compte)).await?;
        assert_eq!(statut, StatusCode::BAD_REQUEST, "{saisie} {autre} {compte}");
    }
    Ok(())
}

#[tokio::test]
async fn garde_le_tri_hors_des_resultats_sauf_demande() -> Result<(), Error> {
    let (app, router) = boites()?;
    {
        let db = app.db.writer()?;
        lettre(
            &db,
            1,
            1,
            "fil-admis",
            "noa@recette.test",
            "Facture de mars",
        )?;
        lettre(
            &db,
            1,
            10,
            "fil-refus",
            "spam@recette.test",
            "Facture urgente",
        )?;
        lettre(
            &db,
            1,
            11,
            "fil-attente",
            "inconnu@recette.test",
            "Facture inconnue",
        )?;
        db.execute_batch(
            "INSERT INTO sender_decisions(account_id,address,state) VALUES
                 (1,'spam@recette.test','refuse'),(1,'inconnu@recette.test','en_attente');",
        )?;
    }
    for suite in [
        "perimetre=reception",
        "perimetre=reception&inclure_tri=2",
        "perimetre=dossier/1",
    ] {
        assert_eq!(
            fils(&chercher(&router, "facture", suite).await?),
            ["fil-admis"],
            "{suite}"
        );
    }
    let avec = chercher(&router, "facture", "perimetre=reception&inclure_tri=1").await?;
    assert_eq!(fils(&avec), ["fil-attente", "fil-refus", "fil-admis"]);
    assert_eq!(avec["inclure_tri"], true);
    assert_eq!(avec["resultats"][0]["tri"], "en_attente");
    assert_eq!(avec["resultats"][1]["tri"], "refuse");
    assert_eq!(avec["resultats"][2].get("tri"), None);
    let tri = chercher(&router, "facture", "perimetre=tri").await?;
    assert_eq!(fils(&tri), ["fil-attente", "fil-refus"]);
    assert_eq!(tri["couverture"]["lettres"], 2);
    Ok(())
}

#[tokio::test]
async fn selectionne_chaque_fil_une_fois_sur_toutes_les_pages_de_la_boite() -> Result<(), Error> {
    let (app, router) = boites()?;
    {
        let db = app.db.writer()?;
        lettre(&db, 1, 1, "ensemble", "noa@recette.test", "Devis")?;
        lettre(&db, 1, 2, "ensemble", "noa@recette.test", "Autre sujet")?;
        lettre(&db, 1, 3, "ensemble", "noa@recette.test", "Devis suivant")?;
        lettre(&db, 1, 4, "seul", "noa@recette.test", "Devis")?;
        lettre(&db, 1, 5, "retire", "leo@ailleurs.test", "Devis")?;
        lettre(&db, 2, 1, "autre dossier", "noa@recette.test", "Devis")?;
        lettre(&db, 3, 1, "autre compte", "noa@recette.test", "Devis")?;
    }
    let filtre = "perimetre=reception&expediteur=recette&taille=1";
    let page = chercher(&router, "devis", filtre).await?;
    assert_eq!(fils(&page), ["seul"]);
    assert!(page["curseur_suivant"].is_string());
    assert!(page.get("selection").is_none());
    let lot = chercher(&router, "devis", &format!("{filtre}&selection=1")).await?;
    assert_eq!(lot["compte"], 1);
    assert_eq!(lot["resultats"], json!([]));
    assert!(lot["curseur_suivant"].is_null());
    let mut selection = lot["selection"].as_array().unwrap().clone();
    selection.sort_by_key(Value::to_string);
    assert_eq!(selection, ["ensemble", "seul"]);
    Ok(())
}
