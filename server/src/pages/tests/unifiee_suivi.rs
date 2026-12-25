use super::*;

const PAGE: &str = "/api/v1/views/reception?unifiee=1";
const SUIVI: &str = "/api/v1/views/reception/changements";

async fn suivre(r: &Router, d: &Value, compte: Option<u8>) -> Result<(StatusCode, Value), Error> {
    requete(
        r,
        Request::post(SUIVI).header("content-type", "application/json"),
        compte,
        Body::from(d.to_string()),
    )
    .await
}

fn demande(page: &Value, borne: Value, ajout: usize) -> Value {
    let revisions: serde_json::Map<String, Value> = page["boites"]
        .as_array()
        .unwrap()
        .iter()
        .map(|b| (b["id"].to_string(), b["revision"].clone()))
        .collect();
    json!({"revisions":revisions,"borne":borne,"capacite":60,"ajout":ajout})
}

#[tokio::test]
async fn deux_pages_puis_un_seul_resume_et_la_seule_place_manquante() -> Result<(), Error> {
    let app = boite()?;
    let r = app.router();
    let alice = Some(1);
    {
        let db = app.db.writer()?;
        super::unifiee::lier(&db)?;
        db.execute("UPDATE inbox_markers SET uidnext=1000", [])?;
        for n in 1..=67 {
            lettre(
                &db,
                if n % 2 == 0 { 1 } else { 3 },
                n,
                &format!("fil-{n:02}"),
                "noa@recette.test",
                json!([]),
            )?;
        }
    }
    let p = lire(&r, PAGE).await?;
    assert_eq!(p["taille"], 30);
    assert_eq!(p["nouveaux"].as_array().unwrap().len(), 30);
    // À la même date, la seconde boîte précède la première, y compris au milieu d’une page.
    let borne = |compte: i64, fil: &str| json!({"date":100,"compte":compte,"fil":fil});
    assert_eq!(p["nouveaux"][29]["id"], "fil-09");
    let mut d = demande(&p, borne(2, "fil-09"), 30);
    let (status, s) = suivre(&r, &d, alice).await?;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(s["modifies"], json!([]));
    assert_eq!(s["suivants"].as_array().unwrap().len(), 30);
    assert_eq!(s["suivants"][3]["id"], "fil-01");
    assert_eq!(s["suivants"][4]["id"], "fil-66");
    let dernier = s["suivants"][29]["id"].as_str().unwrap();
    assert_eq!(dernier, "fil-16");
    d = demande(&s, borne(1, dernier), 0);
    {
        let db = app.db.writer()?;
        db.execute(
            "UPDATE messages SET flags='[\"\\\\Seen\"]' WHERE uid IN (14,16)",
            [],
        )?;
        db.execute("UPDATE messages SET received_at=99 WHERE uid=8", [])?;
        db.execute("DELETE FROM messages WHERE uid=63", [])?;
    }
    let (_, lot) = suivre(&r, &d, alice).await?;
    assert_eq!(lot["modifies"].as_array().unwrap().len(), 1);
    assert_eq!(lot["modifies"][0]["id"], dernier);
    assert_eq!(lot["modifies"][0]["non_lu"], false);
    let mut retires: Vec<String> = serde_json::from_value(lot["retires"]["1"].clone())?;
    retires.sort();
    assert_eq!(retires, ["fil-08", "fil-14"]);
    assert_eq!(lot["retires"]["2"], json!(["fil-63"]));
    assert_eq!(lot["suivants"], json!([]));
    let (_, fin) = suivre(&r, &demande(&lot, borne(1, dernier), 1), alice).await?;
    assert_eq!(fin["suivants"].as_array().unwrap().len(), 1);
    assert_eq!(fin["suivants"][0]["id"], "fil-14");
    assert_eq!(fin["modifies"], json!([]));
    Ok(())
}

#[tokio::test]
async fn remplace_uniquement_le_compte_perime_et_verifie_les_droits_avant_les_resumes()
-> Result<(), Error> {
    let app = boite()?;
    let r = app.router();
    let alice = Some(1);
    {
        let db = app.db.writer()?;
        super::unifiee::lier(&db)?;
        for dossier in [1, 3] {
            for (i, id) in [(1, "meme"), (2, "ancien")] {
                lettre(&db, dossier, i, id, "noa@recette.test", json!([]))?;
            }
        }
    }
    let p = lire(&r, PAGE).await?;
    let mut d = demande(&p, json!({"date":100,"compte":2,"fil":"meme"}), 0);
    d["revisions"]["2"] = json!(-1);
    let (_, lot) = suivre(&r, &d, alice).await?;
    assert_eq!(lot["suivants"], json!([]));
    assert_eq!(lot["remplaces"], json!([2]));
    assert_eq!(lot["modifies"].as_array().unwrap().len(), 1);
    assert_eq!(lot["modifies"][0]["id"], "meme");
    assert_eq!(lot["modifies"][0]["compte"], 2);
    let (_, prive) = suivre(&r, &d, Some(2)).await?;
    assert_eq!(prive["boites"].as_array().unwrap().len(), 1);
    assert_eq!(prive["boites"][0]["id"], 2);
    assert_eq!(suivre(&r, &d, None).await?.0, StatusCode::UNAUTHORIZED);
    let (interdit, _) = requete(
        &r,
        Request::post(SUIVI)
            .header("content-type", "application/json")
            .header("x-pli-compte", "1"),
        Some(2),
        Body::from(d.to_string()),
    )
    .await?;
    assert_eq!(interdit, StatusCode::FORBIDDEN);
    for (champ, n) in [("ajout", 101), ("capacite", 0)] {
        let mut invalide = d.clone();
        invalide[champ] = json!(n);
        assert_eq!(
            suivre(&r, &invalide, alice).await?.0,
            StatusCode::BAD_REQUEST
        );
    }
    let mut limite = d.clone();
    limite["capacite"] = json!(i64::MAX);
    assert_eq!(suivre(&r, &limite, alice).await?.0, StatusCode::OK);
    limite["capacite"] = json!(i64::MAX as u64 + 1);
    assert_eq!(suivre(&r, &limite, alice).await?.0, StatusCode::BAD_REQUEST);
    // La capacité borne aussi une reprise groupée, même quand deux comptes se recouvrent.
    d["revisions"] = json!({});
    d["capacite"] = json!(1);
    let derniere = p["nouveaux"].as_array().unwrap().last().unwrap();
    d["borne"] = json!({"date":derniere["date"],"compte":derniere["compte"],"fil":derniere["id"]});
    let (_, plein) = suivre(&r, &d, alice).await?;
    assert_eq!(plein["remplaces"], json!([1, 2]));
    assert_eq!(plein["modifies"].as_array().unwrap().len(), 1);
    assert_eq!(plein["modifies"][0]["compte"], 2);
    assert_eq!(plein["retires"]["1"], json!(["meme"]));
    d["borne"] = Value::Null;
    d["ajout"] = json!(100);
    let (_, vide) = suivre(&r, &d, alice).await?;
    assert_eq!(vide["remplaces"], json!([]));
    assert_eq!(vide["suivants"].as_array().unwrap().len(), 4);
    Ok(())
}

#[tokio::test]
async fn suit_aussi_les_arrivees_du_flux_reuni() -> Result<(), Error> {
    let app = boite()?;
    let r = app.router();
    {
        let db = app.db.writer()?;
        super::unifiee::lier(&db)?;
        db.execute_batch(
            "INSERT INTO sender_decisions(account_id,address,state,destination) VALUES
                (2,'journal@recette.test','accepte','flux');",
        )?;
        lettre(&db, 3, 1, "gazette", "journal@recette.test", json!([]))?;
        // Une lettre plus ancienne reste au-delà de la fenêtre arrêtée à la gazette.
        lettre(&db, 3, 4, "archive", "journal@recette.test", json!([]))?;
        db.execute(
            "UPDATE messages SET received_at=50 WHERE thread_id='archive'",
            [],
        )?;
    }
    let page = lire(&r, "/api/v1/views/flux?unifiee=1").await?;
    assert_eq!(page["total"], 2);
    let borne = json!({"date":100,"compte":2,"fil":"gazette"});
    let d = demande(&page, borne, 0);
    {
        let db = app.db.writer()?;
        lettre(&db, 3, 2, "suite", "journal@recette.test", json!([]))?;
        db.execute(
            "UPDATE messages SET received_at=130 WHERE thread_id='suite'",
            [],
        )?;
        // Une arrivée en Réception ne regarde pas le Flux.
        lettre(&db, 3, 3, "ailleurs", "noa@recette.test", json!([]))?;
    }
    let (status, lot) = requete(
        &r,
        Request::post("/api/v1/views/flux/changements").header("content-type", "application/json"),
        Some(1),
        Body::from(d.to_string()),
    )
    .await?;
    assert_eq!(status, StatusCode::OK, "{lot}");
    let modifies: Vec<_> = lot["modifies"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| f["id"].clone())
        .collect();
    // Seule l’arrivée du Flux revient : le fil connu n’a pas changé.
    assert_eq!(modifies, [json!("suite")]);
    // Sans place demandée, rien ne vient d’au-delà de la borne.
    assert_eq!(lot["suivants"], json!([]));
    Ok(())
}

#[tokio::test]
async fn relire_remonte_le_bon_fil_dans_la_page_et_le_journal_sans_changer_sa_date()
-> Result<(), Error> {
    let app = boite()?;
    let r = app.router();
    {
        let db = app.db.writer()?;
        super::unifiee::lier(&db)?;
        for (dossier, uid, fil) in [(1, 1, "41"), (1, 2, "40"), (3, 1, "40")] {
            lettre(&db, dossier, uid, fil, "lu@recette.test", json!([r"\Seen"]))?;
        }
        db.execute(
            "UPDATE messages SET received_at=41 WHERE thread_id='41'",
            [],
        )?;
        db.execute(
            "UPDATE messages SET received_at=40 WHERE thread_id='40'",
            [],
        )?;
    }
    let premiere = lire(&r, &format!("{PAGE}&taille=1")).await?;
    assert_eq!(premiere["deja_vus"][0]["id"], "41");
    let relire = |dossier, uid, compte| {
        requete(
            &r,
            Request::post(format!("/api/v1/messages/{dossier}-1-{uid}/reopen"))
                .header("x-pli-compte", compte),
            Some(1),
            Body::empty(),
        )
    };
    let (statut, a) = relire(1, 1, "1").await?;
    assert_eq!(statut, StatusCode::OK);
    let relire_autre_boite = |compte| relire(3, 1, compte);
    let (statut, b) = relire_autre_boite("2").await?;
    assert_eq!(statut, StatusCode::OK);
    assert!(
        a["ouvertures"]["reception"].as_i64().unwrap()
            < b["ouvertures"]["reception"].as_i64().unwrap()
    );
    assert_eq!(relire_autre_boite("1").await?.0, StatusCode::NOT_FOUND);
    let page = lire(&r, &format!("{PAGE}&taille=1")).await?;
    let tete = &page["deja_vus"][0];
    assert_eq!(tete["id"], "40");
    assert_eq!(tete["compte"], 2);
    assert_eq!(tete["date"], 40);
    assert_eq!(tete["ouverture"], b["ouvertures"]["reception"]);
    let curseur = page["curseur_suivant"].as_str().unwrap();
    let suite = lire(&r, &format!("{PAGE}&taille=1&curseur={curseur}")).await?;
    assert_eq!(suite["deja_vus"][0]["id"], "41");

    // Une relecture hors de la fenêtre passe devant sa borne. La suite part de cette
    // même borne et ne renvoie pas une deuxième fois le fil qui vient de remonter.
    let borne = json!({"date":40,"ouverture":tete["ouverture"],"compte":2,"fil":"40"});
    let (_, c) = relire(1, 2, "1").await?;
    let (statut, lot) = suivre(&r, &demande(&page, borne, 2), Some(1)).await?;
    assert_eq!(statut, StatusCode::OK);
    assert_eq!(lot["modifies"].as_array().unwrap().len(), 1);
    assert_eq!(lot["modifies"][0]["id"], "40");
    assert_eq!(lot["modifies"][0]["compte"], 1);
    assert_eq!(
        lot["modifies"][0]["ouverture"],
        c["ouvertures"]["reception"]
    );
    assert_eq!(lot["suivants"].as_array().unwrap().len(), 1);
    assert_eq!(lot["suivants"][0]["id"], "41");
    let accueil = lire(&r, &format!("{RECEPTION}?compte=1&taille=1")).await?;
    assert_eq!(accueil["deja_vus"][0]["id"], "40");
    let curseur = accueil["curseur_suivant"].as_str().unwrap();
    let suite = lire(
        &r,
        &format!("{RECEPTION}?compte=1&taille=1&curseur={curseur}"),
    )
    .await?;
    assert_eq!(suite["deja_vus"][0]["id"], "41");
    assert!(suite["curseur_suivant"].is_null());
    Ok(())
}

#[tokio::test]
async fn limite_la_pile_aux_trois_premiers_fils_reunis_meme_quand_la_reception_se_vide()
-> Result<(), Error> {
    let app = boite()?;
    let route = app.router();
    {
        let db = app.db.writer()?;
        super::unifiee::lier(&db)?;
        for dossier in [1, 3] {
            for (uid, id) in [(1, "a"), (2, "b")] {
                lettre(&db, dossier, uid, id, "lea@recette.test", json!([]))?;
            }
        }
    }
    let avant = lire(&route, PAGE).await?;
    assert_eq!(avant["total"], 4);
    assert!(avant.get("reponses").is_none());
    let revision = lire(&route, &format!("{RECEPTION}?compte=1")).await?["revision"]
        .as_i64()
        .unwrap();
    app.db.writer()?.execute(
        "INSERT INTO thread_marks SELECT account_id,thread_id,'repondre_plus_tard' FROM messages",
        [],
    )?;
    let etat = lire(&route, PAGE).await?;
    assert_eq!(etat["total"], 0);
    assert_eq!(etat["reponses"]["total"], 4);
    let cartes = |page: &Value| {
        page["reponses"]["fils"]
            .as_array()
            .unwrap()
            .iter()
            .map(|fil| json!([fil["compte"], fil["id"]]))
            .collect::<Vec<_>>()
    };
    assert_eq!(
        cartes(&etat),
        [json!([2, "b"]), json!([2, "a"]), json!([1, "b"])]
    );
    let dernier = avant["nouveaux"].as_array().unwrap().last().unwrap();
    let borne = json!({"date":dernier["date"], "compte":dernier["compte"], "fil":dernier["id"]});
    let lot = suivre(&route, &demande(&avant, borne, 0), Some(1)).await?.1;
    assert_eq!(lot["reponses"], etat["reponses"]);
    assert_eq!(lot["retires"]["2"].as_array().unwrap().len(), 2);
    let seules = lire(
        &route,
        &format!("/api/v1/changes?depuis={revision}&compte=1"),
    )
    .await?;
    assert_eq!(seules["reponses"]["total"], 2);
    assert_eq!(cartes(&seules), [json!([1, "b"]), json!([1, "a"])]);
    assert_eq!(seules["vues"]["reception"]["retires"], json!(["a", "b"]));
    let pile = lire(&route, "/api/v1/views/repondre_plus_tard?unifiee=1").await?;
    assert_eq!(pile["total"], 4);
    assert!(pile.get("reponses").is_none());
    app.db.writer()?.execute(
        "DELETE FROM thread_marks WHERE account_id=1 OR thread_id='b'",
        [],
    )?;
    let seule = lire(&route, PAGE).await?;
    assert_eq!(seule["reponses"]["total"], 1);
    assert_eq!(seule["reponses"]["fils"][0]["id"], "a");
    assert_eq!(seule["reponses"]["fils"][0]["compte"], 2);
    assert_eq!(seule["total"], 3);
    app.db.writer()?.execute("DELETE FROM thread_marks", [])?;
    let retour = suivre(&route, &demande(&etat, Value::Null, 30), Some(1))
        .await?
        .1;
    assert!(retour.get("reponses").is_none());
    assert_eq!(retour["suivants"].as_array().unwrap().len(), 4);
    Ok(())
}
