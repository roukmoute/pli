use super::*;

const ADRESSE: &str = "lea@recette.test";
const FICHE: &str = "/api/v1/people/profile?adresse=lea%40recette.test";
const FILS: &str = "/api/v1/people/threads?adresse=lea%40recette.test";
const COURRIER: &str = r#"
UPDATE inbox_markers SET uidnext=100 WHERE account_id=2;
INSERT INTO messages(account_id,folder_id,uidvalidity,uid,thread_id,sender_address,sender_name,subject,received_at,recipients,flags,size,has_attachments,snippet)
VALUES (1,1,1,1,'fil','lea@recette.test','Léa','Départ',300,'{}','[]',1,0,'Premier'),
(1,1,1,2,'fil','alice@recette.test','Alice','Re: Départ',301,'{"cc":[{"address":"lea@recette.test"}],"to":[{"address":"lea@recette.test"}]}','["\\Seen"]',1,0,'Retour'),
(1,1,1,3,'autre','leane@recette.test','Léane','Hors sujet',304,'{}','[]',1,0,''),
(1,1,1,4,'deux','pro@recette.test','Léa','Projet',302,'{}','[]',1,0,''),
(2,3,1,1,'secret','lea@recette.test','Léa','Privé',305,'{}','[]',1,0,'');
INSERT INTO sent_recipients(account_id,address,name,last_sent,sent_count) VALUES(1,'lea@recette.test','Léa',100,3);
"#;

async fn modifier(
    router: &Router,
    cible: &str,
    demande: &Value,
    statut: StatusCode,
) -> Result<Value, Error> {
    let requete = Request::put(format!("/api/v1/people/{cible}"))
        .header(
            COOKIE,
            format!("__Host-pli_session={}", hex::encode(jeton(1))),
        )
        .header("Content-Type", "application/json")
        .body(Body::from(demande.to_string()))?;
    let reponse = router.clone().oneshot(requete).await?;
    let code = reponse.status();
    let corps = to_bytes(reponse.into_body(), usize::MAX).await?;
    assert_eq!(code, statut, "{}", String::from_utf8_lossy(&corps));
    Ok(serde_json::from_slice(&corps)?)
}

async fn historique(router: &Router, options: &str) -> Result<Value, Error> {
    let (statut, corps) = appeler(router, &format!("{FILS}{options}"), Some(1)).await?;
    assert_eq!(statut, StatusCode::OK, "{corps}");
    assert_eq!(corps["compte"], 1);
    Ok(corps)
}

#[tokio::test]
async fn historique_exact_par_boite_sens_et_fil() -> Result<(), Error> {
    let (app, router) = boites()?;
    app.db.writer()?.execute_batch(COURRIER)?;
    for uri in [FICHE, FILS] {
        assert_eq!(
            appeler(&router, uri, None).await?.0,
            StatusCode::UNAUTHORIZED
        );
    }
    let tous = historique(&router, "").await?;
    assert_eq!(
        tous["fils"],
        json!([{"id":"fil","objet":"Re: Départ","nom":"Alice","adresse":"alice@recette.test",
        "extrait":"Retour","date":301,"nombre":2,"non_lu":false}])
    );
    assert_eq!(tous["suite"], false);
    let de = historique(&router, "&sens=de").await?;
    assert_eq!(de["fils"][0]["objet"], "Départ");
    assert_eq!(de["fils"][0]["non_lu"], true);
    let a = historique(&router, "&sens=a").await?;
    assert_eq!(a["fils"][0]["nombre"], 1);
    assert_eq!(a["fils"][0]["nom"], "Alice");
    app.db.writer()?.execute_batch(
        "UPDATE messages SET recipients='{}' WHERE uid=2;
         DELETE FROM messages WHERE uid=1 AND account_id=1;",
    )?;
    assert_eq!(historique(&router, "").await?["fils"], json!([]));
    assert_eq!(
        appeler(&router, FILS, Some(2)).await?.1["fils"][0]["id"],
        "secret"
    );
    Ok(())
}

#[tokio::test]
async fn curseur_stable_meme_date_et_trente_fils_exacts() -> Result<(), Error> {
    let (app, router) = boites()?;
    app.db.writer()?.execute_batch("UPDATE inbox_markers SET uidnext=100; WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<30)
        INSERT INTO messages(account_id,folder_id,uidvalidity,uid,thread_id,sender_address,subject,received_at,recipients,flags,size,has_attachments,snippet)
        SELECT 1,1,1,i,printf('fil%02d',i),'lea@recette.test','Objet',100,'{}','[]',1,0,'' FROM n;")?;
    assert_eq!(historique(&router, "").await?["suite"], false);
    app.db.writer()?.execute_batch("INSERT INTO messages(account_id,folder_id,uidvalidity,uid,thread_id,sender_address,subject,received_at,recipients,flags,size,has_attachments,snippet)
        VALUES(1,1,1,31,'fil31','lea@recette.test','Objet',100,'{}','[]',1,0,'')")?;
    let page = historique(&router, "").await?;
    assert_eq!(page["suite"], true);
    assert_eq!(page["fils"].as_array().unwrap().len(), 30);
    assert_eq!(page["fils"][29]["id"], "fil02");
    let suite = historique(&router, "&avant=100&fil=fil02").await?;
    assert_eq!(suite["fils"][0]["id"], "fil01");
    for options in ["&avant=100", "&fil=fil02"] {
        assert_eq!(
            appeler(&router, &format!("{FILS}{options}"), Some(1))
                .await?
                .0,
            StatusCode::UNPROCESSABLE_ENTITY
        );
    }
    Ok(())
}

#[tokio::test]
async fn fiche_privee_et_alias_ne_partagent_pas_les_donnees_entre_comptes() -> Result<(), Error> {
    let (app, router) = boites()?;
    app.db.writer()?.execute_batch(COURRIER)?;
    let mut fiche = appeler(&router, FICHE, Some(1)).await?.1;
    assert_eq!(fiche["version"], 0);
    assert_eq!(fiche["nom"], "Léa");
    assert_eq!(fiche["profil"]["principal"], ADRESSE);
    assert_eq!(adresses(&router, "lea", 1).await?, [ADRESSE]);
    fiche["profil"] = json!({"nom":" Léa M. ","principal":ADRESSE,"autre":"pro@RECETTE.test","note":"<b>Projet</b><script>alert()</script>",
        "etiquette":" Atelier ","photo":"data:image/jpeg;base64,/9j/","masquer":true,"notifier":true,"grouper":true});
    let resultat = modifier(&router, "profile", &fiche, StatusCode::OK).await?;
    assert_eq!(resultat["version"], 1);
    assert_eq!(resultat["profil"]["nom"], "Léa M.");
    assert_eq!(resultat["profil"]["autre"], "pro@recette.test");
    assert_eq!(resultat["etiquettes"], json!(["Atelier"]));
    let note = resultat["profil"]["note"].as_str().unwrap();
    assert!(note.contains("Projet") && !note.contains("script"));
    assert!(adresses(&router, "lea", 1).await?.is_empty());
    assert_eq!(
        historique(&router, "").await?["fils"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    let etiquetes = historique(&router, "&etiquette=Atelier").await?;
    assert_eq!(etiquetes["fils"][1]["objet"], "Départ");
    let page = appeler(&router, "/api/v1/views/reception", Some(1))
        .await?
        .1;
    let fil = page["nouveaux"]
        .as_array()
        .expect("nouveaux")
        .iter()
        .find(|f| f["id"] == "deux")
        .expect("Projet");
    assert_eq!(fil["groupe"], ADRESSE);
    assert_eq!(fil["etiquette"], "Atelier");
    assert_eq!(fil["alerte"], true);
    assert_eq!(fil["expediteur"]["nom"], "Léa M.");
    assert!(!page.to_string().contains("<b>Projet"));
    let bob = appeler(&router, FICHE, Some(2)).await?.1;
    assert_eq!(bob["profil"]["note"], "");
    assert_eq!(bob["etiquettes"], json!([]));
    modifier(&router, "profile", &fiche, StatusCode::CONFLICT).await?;
    let mut alias = appeler(
        &router,
        "/api/v1/people/profile?adresse=pro@recette.test",
        Some(1),
    )
    .await?
    .1;
    assert_eq!(alias["origine"], ADRESSE);
    alias["profil"]["masquer"] = json!(false);
    let meme = modifier(&router, "profile", &alias, StatusCode::OK).await?;
    assert_eq!(meme["adresse"], "pro@recette.test");
    assert_eq!(adresses(&router, "lea", 1).await?, [ADRESSE]);
    let mut autre = appeler(
        &router,
        "/api/v1/people/profile?adresse=tiers@recette.test",
        Some(1),
    )
    .await?
    .1;
    autre["profil"]["autre"] = json!(ADRESSE);
    modifier(&router, "profile", &autre, StatusCode::CONFLICT).await?;
    Ok(())
}

#[tokio::test]
async fn destination_utilise_la_decision_de_tri_sans_ecraser_une_revision() -> Result<(), Error> {
    let (app, router) = boites()?;
    app.db.writer()?.execute_batch(COURRIER)?;
    let mut revision = 0;
    for (cible, etat, lieu) in [
        ("flux", "accepte", "flux"),
        ("refus", "refuse", "reception"),
        ("justificatifs", "accepte", "justificatifs"),
        ("reception", "accepte", "reception"),
    ] {
        let d = json!({"adresse":ADRESSE,"revision":revision,"destination":cible});
        let r = modifier(&router, "delivery", &d, StatusCode::OK).await?;
        assert_eq!(r["decision"]["etat"], etat);
        assert_eq!(r["decision"]["destination"], lieu);
        revision = r["decision"]["revision"].as_i64().unwrap();
        modifier(&router, "delivery", &d, StatusCode::CONFLICT).await?;
    }
    assert!(appeler(&router, FICHE, Some(2)).await?.1["decision"].is_null());
    Ok(())
}

#[tokio::test]
async fn controle_les_limites_avant_de_stocker_la_fiche() -> Result<(), Error> {
    let (_app, router) = boites()?;
    let mut fiche = appeler(&router, FICHE, Some(1)).await?.1;
    for (champ, texte) in [
        ("nom", "x".repeat(101)),
        ("nom", "a\nb".into()),
        ("etiquette", "x".repeat(33)),
        ("principal", "invalide".into()),
        ("autre", ADRESSE.into()),
        ("autre", format!("{}@recette.test", "a".repeat(243))),
        ("photo", "https://recette.test/a.jpg".into()),
        ("photo", "data:image/jpeg;base64,AA==".into()),
        (
            "photo",
            format!("data:image/jpeg;base64,/9j/{}", "A".repeat(32768)),
        ),
        ("note", "a".repeat(65537)),
    ] {
        let mut essai = fiche.clone();
        essai["profil"][champ] = json!(texte);
        let erreur = modifier(&router, "profile", &essai, StatusCode::UNPROCESSABLE_ENTITY).await?;
        assert!(erreur.to_string().contains("fiche_invalide"));
    }
    fiche["profil"]["nom"] = json!("a".repeat(100));
    fiche["profil"]["etiquette"] = json!("b".repeat(32));
    fiche["profil"]["note"] = json!("c".repeat(65536));
    fiche["profil"]["photo"] = json!(format!("data:image/jpeg;base64,/9j/{}", "A".repeat(32764)));
    modifier(&router, "profile", &fiche, StatusCode::OK).await?;
    Ok(())
}

#[tokio::test]
async fn renommer_un_correspondant_invalide_les_listes_mais_pas_une_note() -> Result<(), Error> {
    let (app, router) = boites()?;
    app.db.writer()?.execute_batch(COURRIER)?;
    app.db
        .writer()?
        .execute_batch("INSERT INTO recycling_rules VALUES(1,'adresse','lea@recette.test',90);")?;
    let revision = || -> Result<i64, Error> {
        Ok(app.db.reader()?.query_row(
            "SELECT revision FROM account_revisions WHERE account_id=1",
            [],
            |r| r.get(0),
        )?)
    };
    let mut fiche = appeler(&router, FICHE, Some(1)).await?.1;
    assert_eq!(fiche["jours"], 90);
    let initial = revision()?;
    fiche["profil"]["note"] = json!("Information privée");
    fiche = modifier(&router, "profile", &fiche, StatusCode::OK).await?;
    assert_eq!(revision()?, initial);
    fiche["profil"]["nom"] = json!("Léa Martin");
    fiche = modifier(&router, "profile", &fiche, StatusCode::OK).await?;
    let apres = revision()?;
    assert!(apres > initial);
    fiche["profil"]["note"] = json!("Nouveau texte");
    fiche = modifier(&router, "profile", &fiche, StatusCode::OK).await?;
    assert_eq!(revision()?, apres);
    fiche["profil"]["etiquette"] = json!("Dossier");
    modifier(&router, "profile", &fiche, StatusCode::OK).await?;
    assert!(revision()? > apres);
    Ok(())
}

#[tokio::test]
async fn accepte_254_octets_et_refuse_controle_ou_depassement() -> Result<(), Error> {
    let (_app, router) = boites()?;
    let nom = format!(
        "{}@{}.{}.{}.test",
        "a".repeat(64),
        "b".repeat(62),
        "c".repeat(60),
        "d".repeat(60)
    );
    assert_eq!(nom.len(), 254);
    let cible = |s: &str| format!("/api/v1/people/profile?adresse={s}");
    assert_eq!(
        appeler(&router, &cible(&nom), Some(1)).await?.0,
        StatusCode::OK
    );
    for valeur in [format!("{nom}e"), format!("%0A{ADRESSE}")] {
        assert_eq!(
            appeler(&router, &cible(&valeur), Some(1)).await?.0,
            StatusCode::UNPROCESSABLE_ENTITY
        );
    }
    Ok(())
}
