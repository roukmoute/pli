use crate::{
    Error,
    test_support::{TestApp, alice_et_bob, appeler},
};
use axum::{
    Router,
    http::{Method, StatusCode},
};
use serde_json::{Value, json};

const URI: &str = "/v1/workflows";

fn banc() -> Result<(TestApp, Router), Error> {
    let app = alice_et_bob();
    app.db.writer()?.execute_batch(
        "INSERT INTO messages(account_id,folder_id,uidvalidity,uid,thread_id,sender_name,
             sender_address,recipients,subject,received_at,flags,size,has_attachments,snippet)
         VALUES (1,1,1,6,'a','Luc','luc@recette.test','{}','Visite',1,'[]',20,0,''),
                (1,2,1,7,'a','Zoé','zoe@recette.test','{}','Re: Visite',2,'[]',20,1,''),
                (1,1,1,8,'b',NULL,'pro@recette.test','{}','Travaux',3,'[]',20,0,''),
                (1,1,1,11,'c',NULL,'autre@recette.test','{}','En attente',4,'[]',20,0,'');",
    )?;
    let routeur = super::router().with_state(app.db.clone());
    Ok((app, routeur))
}

async fn modifier(r: &Router, geste: Value) -> Value {
    let (statut, valeur) = appeler(r, Method::POST, URI, 1, Some(geste)).await;
    assert_eq!(statut, StatusCode::OK, "{valeur}");
    valeur
}

#[tokio::test]
async fn suivre_un_fil_entier_dans_deux_tableaux_et_retrouver_son_etape() -> Result<(), Error> {
    let (app, r) = banc()?;
    let liste = modifier(
        &r,
        json!({"action":"creer","nom":"  Maison  ","fils":["a"]}),
    )
    .await;
    assert_eq!(
        liste,
        json!([{"id":1,"nom":"Maison","etapes":[{"id":1,"nom":"","fils":["a"]}]}])
    );
    modifier(
        &r,
        json!({"action":"renommer_etape","etape":1,"nom":" À faire "}),
    )
    .await;
    modifier(
        &r,
        json!({"action":"ajouter_etape","workflow":1,"nom":" Devis "}),
    )
    .await;
    modifier(&r, json!({"action":"creer","nom":"Autre","fils":["a"]})).await;
    modifier(
        &r,
        json!({"action":"renommer","workflow":2,"nom":" Suivi "}),
    )
    .await;
    let lot = json!({"action":"classer","etape":2,"fils":["a","b"]});
    let apres = modifier(&r, lot.clone()).await;
    assert_eq!(modifier(&r, lot).await, apres);
    drop(r);
    let app = app.reopen()?;
    let r = super::router().with_state(app.db.clone());
    assert_eq!(
        appeler(&r, Method::GET, URI, 1, None).await,
        (
            StatusCode::OK,
            json!([
                {"id":1,"nom":"Maison","etapes":[{"id":1,"nom":"À faire","fils":[]},{"id":2,"nom":"Devis","fils":["a","b"]}]},
                {"id":2,"nom":"Suivi","etapes":[{"id":3,"nom":"","fils":["a"]}]}
            ])
        )
    );
    assert_eq!(
        appeler(&r, Method::GET, "/v1/workflows/1", 1, None).await,
        (
            StatusCode::OK,
            json!([
                {"fil":"a","objet":"Re: Visite","nombre":2,"nom":"Zoé"},
                {"fil":"b","objet":"Travaux","nombre":1,"nom":"pro@recette.test"}
            ])
        )
    );
    let reste = modifier(&r, json!({"action":"retirer","workflow":1,"fil":"a"})).await;
    assert_eq!(reste[0]["etapes"][1]["fils"], json!(["b"]));
    assert_eq!(reste[1]["etapes"][0]["fils"], json!(["a"]));
    let reste = modifier(&r, json!({"action":"supprimer_etape","etape":2})).await;
    assert_eq!(
        reste[0]["etapes"],
        json!([{"id":1,"nom":"À faire","fils":[]}])
    );
    assert_eq!(
        modifier(&r, json!({"action":"supprimer","workflow":2})).await,
        json!([reste[0]])
    );
    assert_eq!(
        app.db
            .reader()?
            .query_row("SELECT count(*) FROM messages", [], |r| r.get::<_, i64>(0))?,
        4
    );
    Ok(())
}

#[tokio::test]
async fn une_boite_ne_peut_ni_voir_ni_modifier_le_tableau_d_une_autre() -> Result<(), Error> {
    let (_app, r) = banc()?;
    let avant = modifier(&r, json!({"action":"creer","nom":"Visites","fils":["a"]})).await;
    let workflow = &avant[0]["id"];
    let etape = &avant[0]["etapes"][0]["id"];
    let cartes = format!("{URI}/{workflow}");
    for url in [URI, cartes.as_str()] {
        assert_eq!(
            appeler(&r, Method::GET, url, 2, None).await,
            (StatusCode::OK, json!([]))
        );
    }
    for geste in [
        json!({"action":"ajouter_etape","workflow":workflow,"nom":"Test"}),
        json!({"action":"renommer","workflow":workflow,"nom":"Test"}),
        json!({"action":"renommer_etape","etape":etape,"nom":"Test"}),
        json!({"action":"classer","etape":etape,"fils":["a"]}),
        json!({"action":"retirer","workflow":workflow,"fil":"a"}),
        json!({"action":"supprimer","workflow":workflow}),
    ] {
        assert_eq!(
            appeler(&r, Method::POST, URI, 2, Some(geste)).await.0,
            StatusCode::CONFLICT
        );
    }
    for geste in [
        json!({"action":"creer","nom":"Test","fils":["b","absent"]}),
        json!({"action":"classer","etape":etape,"fils":["b","c"]}),
        json!({"action":"supprimer_etape","etape":etape}),
    ] {
        assert_eq!(
            appeler(&r, Method::POST, URI, 1, Some(geste)).await.0,
            StatusCode::CONFLICT
        );
    }
    assert_eq!(appeler(&r, Method::GET, URI, 1, None).await.1, avant);
    Ok(())
}

#[tokio::test]
async fn refuse_les_noms_invalides_et_les_lots_vides() -> Result<(), Error> {
    let (_app, r) = banc()?;
    let liste = modifier(&r, json!({"action":"creer","nom":"é".repeat(100)})).await;
    assert_eq!(liste[0]["nom"], "é".repeat(100));
    let etape = liste[0]["etapes"][0]["id"].as_i64().expect("étape créée");
    for geste in [
        json!({"action":"creer","nom":"  "}),
        json!({"action":"creer","nom":"x\ny"}),
        json!({"action":"creer","nom":"é".repeat(101)}),
        json!({"action":"classer","etape":etape,"fils":[]}),
    ] {
        assert_eq!(
            appeler(&r, Method::POST, URI, 1, Some(geste)).await.0,
            StatusCode::UNPROCESSABLE_ENTITY
        );
    }
    Ok(())
}

#[tokio::test]
async fn la_carte_suit_une_fusion() -> Result<(), Error> {
    let (app, r) = banc()?;
    modifier(
        &r,
        json!({"action":"creer","nom":"Chantier","fils":["a","b"]}),
    )
    .await;
    app.db.writer()?.execute_batch(
        "UPDATE messages SET thread_id='b' WHERE thread_id='a'; DELETE FROM messages WHERE uid=7;",
    )?;
    assert_eq!(
        appeler(&r, Method::GET, "/v1/workflows/1", 1, None).await.1,
        json!([
            {"fil":"b","objet":"Travaux","nombre":2,"nom":"pro@recette.test"}
        ])
    );
    Ok(())
}

#[tokio::test]
async fn la_carte_disparait_avec_la_derniere_lettre() -> Result<(), Error> {
    let (app, r) = banc()?;
    modifier(&r, json!({"action":"creer","nom":"Chantier","fils":["a"]})).await;
    app.db.writer()?.execute("DELETE FROM messages", [])?;
    assert_eq!(
        app.db
            .reader()?
            .query_row("SELECT count(*) FROM workflow_threads", [], |r| r
                .get::<_, i64>(0))?,
        0
    );
    Ok(())
}
