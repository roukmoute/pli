//! Comptes d’un profil, désactivation confirmée et boîtes externes.

use super::*;

fn profil_actif(app: &TestApp, nom: &str, domaine: &str, externe: bool) -> Result<i64, Error> {
    Ok(app.db.writer()?.query_row(
        "INSERT INTO server_profiles(name,imap_host,imap_port,imap_tls,smtp_host,smtp_port,smtp_tls,
            domains,active,local_test,external_mailboxes)
         VALUES(?1,'127.0.0.1',993,'implicit','127.0.0.1',465,'implicit',json_array(?2),1,1,?3)
         RETURNING id",
        rusqlite::params![nom, domaine, externe],
        |r| r.get(0),
    )?)
}

#[tokio::test]
async fn desactive_un_profil_apres_avoir_confirme_les_comptes_qu_il_coupe() -> Result<(), Error> {
    let (app, router) = banc()?;
    let autre = profil_actif(&app, "Autre", "autre.test", false)?;
    app.db.writer()?.execute_batch(&format!(
        "INSERT INTO users VALUES(3);
         INSERT INTO accounts VALUES(3,3,'carol@autre.test',{autre},x'');"
    ))?;
    let (status, comptes) = json(&router, Method::GET, "/servers/1/accounts", &Value::Null).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        comptes,
        json!({"comptes":[{"id":1,"adresse":"a…@recette.test"},{"id":2,"adresse":"b…@recette.test"}]})
    );
    assert_eq!(
        json(&router, Method::GET, "/servers/99/accounts", &Value::Null)
            .await
            .0,
        StatusCode::NOT_FOUND
    );
    // Une modification qui désactive le profil s’arrête avant le diagnostic.
    let mut profil = Profile::presets(true).pop().unwrap();
    profil.active = false;
    let (status, refus) = authorized(
        &router,
        Method::PUT,
        "/1",
        &json!({"profile": profil, "credentials": {"username": "alice", "password": "x"}}),
    )
    .await;
    assert_eq!(
        (status, refus["code"].clone(), refus["comptes"].clone()),
        (
            StatusCode::CONFLICT,
            json!("desactivation_a_confirmer"),
            comptes["comptes"].clone()
        )
    );
    // Les comptes confirmés doivent être exactement ceux du profil.
    for confirmes in [json!([1]), json!([1, 2, 3]), json!([])] {
        let (status, reponse) = json(
            &router,
            Method::POST,
            "/servers/1/deactivate",
            &json!({ "comptes": confirmes }),
        )
        .await;
        assert_eq!(
            (status, reponse["code"].clone(), reponse["comptes"].clone()),
            (
                StatusCode::CONFLICT,
                json!("comptes_modifies"),
                comptes["comptes"].clone()
            )
        );
    }
    assert_eq!(
        json(
            &router,
            Method::POST,
            "/servers/1/deactivate",
            &json!({"comptes": "1"})
        )
        .await
        .0,
        StatusCode::UNPROCESSABLE_ENTITY
    );
    assert_eq!(
        json(
            &router,
            Method::POST,
            "/servers/99/deactivate",
            &json!({"comptes": []})
        )
        .await
        .0,
        StatusCode::NOT_FOUND
    );
    let (status, serveur) = json(
        &router,
        Method::POST,
        "/servers/1/deactivate",
        &json!({"comptes": [2, 1, 1]}),
    )
    .await;
    assert_eq!(
        (status, serveur["id"].clone(), serveur["active"].clone()),
        (StatusCode::OK, json!(1), json!(false))
    );
    let actifs: Vec<(i64, bool)> = app
        .db
        .reader()?
        .prepare("SELECT id,active FROM server_profiles ORDER BY id")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    assert_eq!(actifs, [(1, false), (autre, true)]);
    // Un profil sans compte se désactive sans liste à confirmer.
    let vide = profil_actif(&app, "Vide", "vide.test", false)?;
    let (status, _) = json(
        &router,
        Method::POST,
        &format!("/servers/{vide}/deactivate"),
        &json!({"comptes": []}),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    Ok(())
}

#[tokio::test]
async fn un_seul_profil_actif_accepte_les_boites_externes_et_sert_les_domaines_non_cites()
-> Result<(), Error> {
    let (app, router) = banc()?;
    assert!(admin_for_domain(&app, "externe.test")?.is_none());
    let externe = profil_actif(&app, "Externe", "autre.test", true)?;
    assert_eq!(admin_for_domain(&app, "externe.test")?, Some(externe));
    // Un domaine cité garde son profil.
    let cite = profil_actif(&app, "Cité", "cite.test", false)?;
    assert_eq!(admin_for_domain(&app, "CITE.test")?, Some(cite));
    let mut second = Profile::presets(true).pop().unwrap();
    second.external_mailboxes = true;
    second.domains = vec!["second.test".into()];
    let (status, refus) = authorized(
        &router,
        Method::POST,
        "",
        &json!({"profile": second, "credentials": {"username": "alice", "password": "x"}}),
    )
    .await;
    assert_eq!(
        (status, refus["code"].clone()),
        (
            StatusCode::UNPROCESSABLE_ENTITY,
            json!("boites_externes_en_double")
        )
    );
    // Le profil qui les accepte déjà peut se modifier, et un profil inactif peut les accepter.
    let db = app.db.reader()?;
    let profil = profiles::list(&db)?
        .into_iter()
        .find(|s| s.id == externe)
        .unwrap()
        .profile;
    assert!(profil.external_mailboxes);
    assert!(!profiles::externes_en_double(&db, Some(externe), &profil)?);
    second.active = false;
    assert!(!profiles::externes_en_double(&db, None, &second)?);
    Ok(())
}

fn admin_for_domain(app: &TestApp, domaine: &str) -> Result<Option<i64>, Error> {
    Ok(for_domain(&*app.db.reader()?, domaine)?.map(|s| s.id))
}
