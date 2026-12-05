use super::*;

const TOUTES: &str = "/api/v1/views/reception?unifiee=1";
fn lier(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch(
        "DELETE FROM mailbox_owners WHERE user_id=2;
        UPDATE accounts SET user_id=1 WHERE id=2;
        UPDATE inbox_markers SET uidnext=10 WHERE account_id=2;",
    )
}

#[tokio::test]
async fn fusionne_les_sections_avec_un_curseur_stable_et_les_droits_du_cookie() -> Result<(), Error>
{
    let app = boite()?;
    let router = app.router();
    let adresse = "lea@recette.test";
    {
        let db = app.db.writer()?;
        lier(&db)?;
        lettre(&db, 1, 1, "meme", adresse, json!([]))?;
        lettre(&db, 3, 1, "meme", adresse, json!(["\\Seen"]))?;
        lettre(&db, 1, 2, "apres", adresse, json!([]))?;
        lettre(&db, 3, 2, "avant", adresse, json!([]))?;
        db.execute(
            "UPDATE messages SET received_at=110 WHERE thread_id='avant'",
            [],
        )?;
        db.execute(
            "UPDATE messages SET received_at=90 WHERE thread_id='apres'",
            [],
        )?;
    }
    let p = lire(&router, &format!("{TOUTES}&taille=2")).await?;
    assert_eq!(p["total"], 4);
    assert_eq!(p["nouveaux"][0]["id"], "avant");
    assert_eq!(p["deja_vus"][0]["compte"], 2);
    assert_eq!(p["deja_vus"][0]["id"], "meme");
    assert_eq!(p["boites"][0]["adresse"], "alice@recette.test");
    assert_eq!(p["boites"][1]["adresse"], "bob@recette.test");
    for b in p["boites"].as_array().unwrap() {
        assert_eq!(b["total"], 2);
        assert!(b["revision"].as_i64().unwrap() > 0);
    }
    let curseur = p["curseur_suivant"].as_str().unwrap();
    let suite = format!("{TOUTES}&taille=2&curseur={curseur}");
    let q = lire(&router, &suite).await?;
    assert_eq!(q["nouveaux"][0]["id"], "meme");
    assert_eq!(q["nouveaux"][0]["compte"], 1);
    assert_eq!(q["nouveaux"][1]["id"], "apres");
    assert!(q["curseur_suivant"].is_null());
    assert_eq!(
        reponse(&router, &suite, Some(2)).await?.0,
        StatusCode::BAD_REQUEST
    );
    let bob = reponse(&router, TOUTES, Some(2)).await?.1;
    assert_eq!(bob["total"], 2);
    assert_eq!(bob["boites"].as_array().unwrap().len(), 1);
    assert_eq!(
        reponse(&router, TOUTES, None).await?.0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        reponse(&router, TOUTES, Some(3)).await?.0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        reponse(&router, &format!("{TOUTES}&compte=1"), Some(2))
            .await?
            .0,
        StatusCode::FORBIDDEN
    );
    for prop in ["taille=0", "taille=101", "curseur=ff", "curseur=non-hex"] {
        assert_eq!(
            reponse(&router, &format!("{TOUTES}&{prop}"), Some(1))
                .await?
                .0,
            StatusCode::BAD_REQUEST
        );
    }
    let autre = hex::encode(serde_json::to_vec(
        &json!({"boites":[1,2],"date":100,"compte":99,"fil":"meme"}),
    )?);
    assert_eq!(
        reponse(&router, &format!("{TOUTES}&curseur={autre}"), Some(1))
            .await?
            .0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        reponse(&router, "/api/v1/views/reception?unifiee=2", Some(1))
            .await?
            .0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        reponse(&router, "/api/v1/views/reception?unifiee=0", Some(1))
            .await?
            .0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        lire(&router, "/api/v1/views/reception?unifiee=0&compte=1").await?["total"],
        2
    );
    assert_eq!(
        lire(&router, "/api/v1/session").await?["plusieurs_boites"],
        true
    );
    assert!(
        reponse(&router, "/api/v1/session", Some(2))
            .await?
            .1
            .get("plusieurs_boites")
            .is_none()
    );
    Ok(())
}

#[tokio::test]
async fn respecte_le_tri_de_chaque_adresse_et_departage_les_fils_d_une_boite() -> Result<(), Error>
{
    let app = boite()?;
    let r = app.router();
    {
        let db = app.db.writer()?;
        lier(&db)?;
        db.execute_batch(
            "INSERT INTO sender_decisions(account_id,address,state) VALUES
            (1,'lea@recette.test','accepte'),(2,'lea@recette.test','en_attente')",
        )?;
        for (d, u, f) in [(1, 11, "z"), (1, 12, "a"), (3, 11, "attente")] {
            lettre(&db, d, u, f, "lea@recette.test", json!([]))?;
        }
    }
    let a = lire(&r, &format!("{TOUTES}&taille=1")).await?;
    assert_eq!(a["total"], 2);
    assert_eq!(a["nouveaux"][0]["id"], "z");
    let s = lire(
        &r,
        &format!(
            "{TOUTES}&taille=1&curseur={}",
            a["curseur_suivant"].as_str().unwrap()
        ),
    )
    .await?;
    assert_eq!(s["nouveaux"][0]["id"], "a");
    assert!(s["curseur_suivant"].is_null());
    Ok(())
}
