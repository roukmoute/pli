use crate::{
    Error,
    test_support::{TestApp, alice_et_bob, appeler},
};
use axum::{
    Router,
    http::{Method, StatusCode},
};
use serde_json::json;

fn banc() -> Result<(TestApp, Router), Error> {
    let app = alice_et_bob();
    app.db.writer()?.execute_batch(
        "INSERT INTO messages(account_id,folder_id,uidvalidity,uid,thread_id,sender_name,
             sender_address,recipients,subject,received_at,flags,size,has_attachments,snippet)
         VALUES (1,1,1,7,'fil','Léa','lea@recette.test','{}','Festival',1,'[]',20,0,''),
                (1,1,1,10,'fil',NULL,'autre@recette.test','{}','Attente',2,'[]',20,0,'');",
    )?;
    let routeur = super::router().with_state(app.db.clone());
    Ok((app, routeur))
}

async fn ajouter(routeur: &Router, compte: u8, message: &str, texte: &str) -> StatusCode {
    appeler(
        routeur,
        Method::POST,
        "/v1/clips",
        compte,
        Some(json!({"message":message,"texte":texte})),
    )
    .await
    .0
}

#[tokio::test]
async fn une_autre_boite_ne_peut_ni_lire_ni_retirer_un_clip() -> Result<(), Error> {
    let (_app, routeur) = banc()?;
    assert_eq!(
        ajouter(&routeur, 1, "1-1-7", "Samedi").await,
        StatusCode::CREATED
    );
    assert_eq!(
        appeler(&routeur, Method::GET, "/v1/clips", 2, None).await,
        (StatusCode::OK, json!([]))
    );
    assert_eq!(
        appeler(&routeur, Method::DELETE, "/v1/clips/1", 2, None)
            .await
            .0,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        appeler(&routeur, Method::GET, "/v1/clips", 1, None).await.1[0]["texte"],
        "Samedi"
    );
    Ok(())
}

fn deplacer(app: &TestApp) -> Result<(), Error> {
    app.db.writer()?.execute(
        "UPDATE messages SET folder_id=2,uid=4,thread_id='suite' WHERE uid=7",
        [],
    )?;
    Ok(())
}

#[tokio::test]
async fn deux_extraits_distincts_suivent_la_lettre_apres_reouverture() -> Result<(), Error> {
    let (app, routeur) = banc()?;
    for texte in ["  Été\n<code>  ", "Samedi"] {
        assert_eq!(
            ajouter(&routeur, 1, "1-1-7", texte).await,
            StatusCode::CREATED
        );
    }
    drop(routeur);
    let app = app.reopen()?;
    let routeur = super::router().with_state(app.db.clone());
    deplacer(&app)?;
    let attendu = |id, texte: &str| {
        json!({"id":id,"fil":"suite","message":"2-1-4","nom":"Léa",
        "adresse":"lea@recette.test","objet":"Festival","texte":texte})
    };
    let premier = attendu(1, "Été\n<code>");
    assert_eq!(
        appeler(&routeur, Method::GET, "/v1/clips", 1, None).await,
        (StatusCode::OK, json!([attendu(2, "Samedi"), premier]))
    );
    assert_eq!(
        appeler(&routeur, Method::DELETE, "/v1/clips/2", 1, None)
            .await
            .0,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        appeler(&routeur, Method::GET, "/v1/clips", 1, None).await.1,
        json!([premier])
    );
    Ok(())
}

#[tokio::test]
async fn la_suppression_definitive_du_message_retire_son_clip() -> Result<(), Error> {
    let (app, routeur) = banc()?;
    assert_eq!(
        ajouter(&routeur, 1, "1-1-7", "Samedi").await,
        StatusCode::CREATED
    );
    assert_eq!(
        app.db
            .writer()?
            .execute("DELETE FROM messages WHERE uid=7", [])?,
        1
    );
    assert_eq!(
        appeler(&routeur, Method::GET, "/v1/clips", 1, None).await.1,
        json!([])
    );
    Ok(())
}

#[tokio::test]
async fn refuse_une_lettre_inaccessible_ou_un_extrait_invalide() -> Result<(), Error> {
    let (_app, routeur) = banc()?;
    for (compte, lettre) in [(2, "1-1-7"), (1, "1-1-10"), (1, "1-2-7"), (1, "inconnu")] {
        assert_eq!(
            ajouter(&routeur, compte, lettre, "Extrait").await,
            StatusCode::NOT_FOUND
        );
    }
    for texte in [" \n ", &"a".repeat(16_385)] {
        assert_eq!(
            ajouter(&routeur, 1, "1-1-7", texte).await,
            StatusCode::UNPROCESSABLE_ENTITY
        );
    }
    assert_eq!(
        appeler(&routeur, Method::GET, "/v1/clips", 1, None).await.1,
        json!([])
    );
    assert_eq!(
        ajouter(&routeur, 1, "1-1-7", &"é".repeat(8192)).await,
        StatusCode::CREATED
    );
    Ok(())
}
