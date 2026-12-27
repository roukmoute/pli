mod personnes;

use include_dir::{Dir, include_dir};
use rusqlite_migration::Migrations;

use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Request, StatusCode, header::COOKIE},
};
use ring::digest::{SHA256, digest};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use tower::ServiceExt;

use crate::{
    Error,
    brouillons::envoi::{Echec, Issue, Reponse, conclure, retrouve},
    test_support::{BOITES_DE_TEST, TestApp},
};

static MIGRATIONS: Dir<'_> = include_dir!("$CARGO_MANIFEST_DIR/migrations");

fn jeton(compte: u8) -> [u8; 32] {
    [compte; 32]
}

/// Boîtes d’Alice (compte 1) et de Bob (compte 2), chacune avec sa session.
fn boites() -> Result<(TestApp, Router), Error> {
    let app = TestApp::new()?;
    {
        let db = app.db.writer()?;
        db.execute_batch(BOITES_DE_TEST)?;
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

/// Adresses suggérées à ce compte pour cette saisie.
async fn adresses(router: &Router, saisie: &str, compte: u8) -> Result<Vec<String>, Error> {
    let url = format!(
        "/api/v1/recipients/suggest?q={}",
        percent_encoding::utf8_percent_encode(saisie, percent_encoding::NON_ALPHANUMERIC)
    );
    let (statut, corps) = appeler(router, &url, Some(compte)).await?;
    assert_eq!(statut, StatusCode::OK, "{saisie} {corps}");
    Ok(corps["suggestions"]
        .as_array()
        .expect("liste de suggestions")
        .iter()
        .map(|s| s["adresse"].as_str().expect("adresse").to_owned())
        .collect())
}

/// Envoi en cours de tentative de ce brouillon. Comme à la soumission, la file ne garde
/// que les adresses ; les noms restent dans le brouillon.
fn envoi(db: &Connection, compte: i64, id: &str, destinataires: Value) -> rusqlite::Result<usize> {
    db.execute(
        "INSERT INTO drafts(account_id,id,identity,recipients,subject,body_text,body_html)
         VALUES(?1,?2,'alice@recette.test',?3,'Objet','','')",
        params![compte, id, destinataires.to_string()],
    )?;
    db.execute(
        "INSERT INTO outbox(account_id,id,draft_id,draft_version,message_id,state,sender,
             recipients,blind_header,attachments,created_at)
         SELECT ?1,?2,?2,1,'<'||?2||'@recette.test>','tentative','alice@recette.test',
             json_group_array(json_extract(c.value,'$.address')),x'','[]',unixepoch()
         FROM json_each(?3) g, json_each(g.value) c",
        params![compte, id, destinataires.to_string()],
    )
}

fn reponse(adresse: &str, code: u16) -> Reponse {
    Reponse {
        adresse: adresse.into(),
        code,
        texte: String::new(),
    }
}

/// Compte, adresse, nom et nombre d’envois d’un destinataire retenu.
type Retenu = (i64, String, Option<String>, i64);

fn retenus(db: &Connection) -> rusqlite::Result<Vec<Retenu>> {
    db.prepare("SELECT account_id,address,name,sent_count FROM sent_recipients ORDER BY 1,2")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?
        .collect()
}

const ALICE: i64 = 1;
const BOB: i64 = 2;

#[tokio::test]
async fn n_apprend_que_les_destinataires_acceptes_d_un_envoi_accepte() -> Result<(), Error> {
    let (app, _) = boites()?;
    {
        let db = app.db.writer()?;
        for (compte, id, destinataires) in [
            (
                ALICE,
                "a",
                json!({"to": [{"address": "Lea@Recette.test", "name": "Léa Rivière"}],
                       "cc": [{"address": "refuse-x@recette.test"}], "bcc": []}),
            ),
            (
                ALICE,
                "b",
                json!({"to": [{"address": "zoe@recette.test", "name": "Zoé"}]}),
            ),
            (
                ALICE,
                "c",
                json!({"to": [{"address": "yann@recette.test"}]}),
            ),
            (
                ALICE,
                "d",
                json!({"bcc": [{"address": "lea@recette.test", "name": " "}]}),
            ),
            (
                BOB,
                "e",
                json!({"to": [{"address": "lea@recette.test", "name": "Léa"}]}),
            ),
        ] {
            envoi(&db, compte, id, destinataires)?;
        }
    }
    let acceptee = Issue::Acceptee(vec![
        reponse("Lea@Recette.test", 250),
        reponse("refuse-x@recette.test", 550),
    ]);
    conclure(&app.db, ALICE, "a", &acceptee)?;
    let lea = |envois| {
        (
            ALICE,
            "lea@recette.test".into(),
            Some("Léa Rivière".into()),
            envois,
        )
    };
    assert_eq!(retenus(&*app.db.reader()?)?, [lea(1)]);
    // Une tentative déjà conclue ne compte pas deux fois ; un refus ou une issue incertaine
    // n’apprend rien.
    conclure(&app.db, ALICE, "a", &acceptee)?;
    let refus = Issue::Refusee(Echec::Definitive, vec![reponse("zoe@recette.test", 550)]);
    conclure(&app.db, ALICE, "b", &refus)?;
    let incertaine = Issue::Incertaine(vec![reponse("yann@recette.test", 250)]);
    conclure(&app.db, ALICE, "c", &incertaine)?;
    assert_eq!(retenus(&*app.db.reader()?)?, [lea(1)]);
    // Un nouvel envoi accepté garde le dernier nom donné, et compte une fois de plus.
    let encore = Issue::Acceptee(vec![reponse("lea@recette.test", 251)]);
    conclure(&app.db, ALICE, "d", &encore)?;
    conclure(&app.db, BOB, "e", &encore)?;
    let bob = (BOB, "lea@recette.test".into(), Some("Léa".into()), 1);
    assert_eq!(retenus(&*app.db.reader()?)?, [lea(2), bob.clone()]);
    // Un envoi à vérifier compte quand sa lettre est retrouvée dans Envoyés.
    retrouve(&app.db, ALICE, "c")?;
    let apres = [lea(2), (ALICE, "yann@recette.test".into(), None, 1), bob];
    assert_eq!(retenus(&*app.db.reader()?)?, apres);
    // Un envoi qui n’est pas à vérifier, ou qui ne l’est plus, ne compte pas de nouveau.
    for id in ["c", "d", "b"] {
        retrouve(&app.db, ALICE, id)?;
    }
    assert_eq!(retenus(&*app.db.reader()?)?, apres);
    Ok(())
}

#[tokio::test]
async fn suggere_par_debut_de_mot_les_seuls_destinataires_du_compte() -> Result<(), Error> {
    let (app, router) = boites()?;
    app.db.writer()?.execute_batch(
        "INSERT INTO sent_recipients(account_id,address,name,last_sent,sent_count) VALUES
            (1,'lea@recette.test','Léa Rivière',100,3),
            (1,'leon@recette.test','Léon Martin',200,3),
            (1,'zoe@recette.test','Zoé',50,5),
            (1,'martin@recette.test',NULL,10,1),
            (2,'lucie@recette.test','Lucie',300,9);
         INSERT INTO messages(account_id,folder_id,uidvalidity,uid,thread_id,sender_address,
             sender_name,subject,received_at,recipients,flags,size,has_attachments,snippet)
         VALUES(1,1,1,3,'fil','lou@recette.test','Lou','Bonjour',300,'{}','[]',1,0,'');",
    )?;
    let lea = "lea@recette.test";
    let leon = "leon@recette.test";
    assert_eq!(adresses(&router, "le", 1).await?, [leon, lea]);
    assert_eq!(
        adresses(&router, "MART", 1).await?,
        [leon, "martin@recette.test"]
    );
    assert_eq!(adresses(&router, "riv", 1).await?, [lea]);
    assert_eq!(adresses(&router, "lé ri", 1).await?, [lea]);
    assert_eq!(adresses(&router, "lea@rec", 1).await?, [lea]);
    // Bob garde ses destinataires ; un expéditeur reçu mais jamais contacté n’est pas suggéré.
    assert!(adresses(&router, "lu", 1).await?.is_empty());
    assert_eq!(adresses(&router, "lu", 2).await?, ["lucie@recette.test"]);
    assert!(adresses(&router, "lou", 1).await?.is_empty());
    let (statut, corps) = appeler(
        &router,
        "/api/v1/recipients/suggest?q=%20z&taille=1",
        Some(1),
    )
    .await?;
    assert_eq!(statut, StatusCode::OK);
    assert_eq!(
        corps,
        json!({"requete": "z", "suggestions": [{"adresse": "zoe@recette.test", "nom": "Zoé", "envois": 5}]})
    );
    let (_, un) = appeler(&router, "/api/v1/recipients/suggest?q=le&taille=1", Some(1)).await?;
    assert_eq!(un["suggestions"].as_array().map(Vec::len), Some(1));
    Ok(())
}

#[tokio::test]
async fn refuse_une_saisie_invalide() -> Result<(), Error> {
    let (_, router) = boites()?;
    let longue = "a".repeat(128);
    for (url, attendu) in [
        (format!("q={longue}"), StatusCode::OK),
        (format!("q={longue}a"), StatusCode::BAD_REQUEST),
        ("q=le&taille=20".into(), StatusCode::OK),
        ("q=le&taille=21".into(), StatusCode::BAD_REQUEST),
        ("q=le&taille=0".into(), StatusCode::BAD_REQUEST),
        ("q=le&taille=x".into(), StatusCode::BAD_REQUEST),
        ("q=%20".into(), StatusCode::BAD_REQUEST),
        ("q=!!".into(), StatusCode::BAD_REQUEST),
        (String::new(), StatusCode::BAD_REQUEST),
    ] {
        let (statut, corps) = appeler(
            &router,
            &format!("/api/v1/recipients/suggest?{url}"),
            Some(1),
        )
        .await?;
        assert_eq!(statut, attendu, "{url} {corps}");
        if attendu == StatusCode::BAD_REQUEST {
            assert_eq!(corps["code"], "suggestion_invalide", "{url}");
        }
    }
    let (statut, _) = appeler(&router, "/api/v1/recipients/suggest?q=le", None).await?;
    assert_eq!(statut, StatusCode::UNAUTHORIZED);
    Ok(())
}

/// Envoi déjà conclu avant la migration, avec les réponses du relais.
fn conclu(
    db: &Connection,
    compte: i64,
    id: &str,
    etat: &str,
    envoi: (Value, Value, i64),
) -> rusqlite::Result<usize> {
    let (destinataires, reponses, date) = envoi;
    db.execute(
        "INSERT INTO drafts(account_id,id,identity,recipients,subject,body_text,body_html)
         VALUES(?1,?2,'alice@recette.test',?3,'Objet','','')",
        params![compte, id, destinataires.to_string()],
    )?;
    db.execute(
        "INSERT INTO outbox(account_id,id,draft_id,draft_version,message_id,state,sender,
             recipients,blind_header,attachments,responses,created_at)
         VALUES(?1,?2,?2,1,'<'||?2||'@recette.test>',?3,'alice@recette.test','[]',x'','[]',?4,?5)",
        params![compte, id, etat, reponses.to_string(), date],
    )
}

#[test]
fn la_migration_reprend_les_destinataires_des_envois_acceptes() -> Result<(), Error> {
    let dossier = tempfile::tempdir()?;
    let mut db = Connection::open(dossier.path().join("webmail.db"))?;
    let migrations = Migrations::from_directory(&MIGRATIONS)?;
    migrations.to_version(&mut db, 32)?;
    db.execute_batch(BOITES_DE_TEST)?;
    let accepte = |adresse: &str| json!([{"adresse": adresse, "code": 250, "texte": ""}]);
    let lea = |nom: &str| json!({"to": [{"address": "Lea@Recette.test", "name": nom}]});
    conclu(
        &db,
        1,
        "a",
        "classe",
        (
            lea("Léa"),
            json!([
                {"adresse": "Lea@Recette.test", "code": 250, "texte": ""},
                {"adresse": "refuse-x@recette.test", "code": 550, "texte": ""}
            ]),
            100,
        ),
    )?;
    conclu(
        &db,
        1,
        "b",
        "accepte",
        (lea("Léa Rivière"), accepte("lea@recette.test"), 300),
    )?;
    conclu(
        &db,
        1,
        "c",
        "classe",
        (lea(" "), accepte("lea@recette.test"), 200),
    )?;
    conclu(
        &db,
        1,
        "d",
        "incertain",
        (json!({}), accepte("yann@recette.test"), 400),
    )?;
    conclu(
        &db,
        1,
        "e",
        "refuse",
        (json!({}), accepte("zoe@recette.test"), 500),
    )?;
    conclu(
        &db,
        2,
        "f",
        "classe",
        (json!([]), accepte("noa@recette.test"), 600),
    )?;
    migrations.to_latest(&mut db)?;
    let retenus: Vec<(i64, String, Option<String>, i64, i64)> = db
        .prepare(
            "SELECT account_id,address,name,last_sent,sent_count FROM sent_recipients ORDER BY 1,2",
        )?
        .query_map([], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
        })?
        .collect::<rusqlite::Result<_>>()?;
    assert_eq!(
        retenus,
        [
            (
                1,
                "lea@recette.test".into(),
                Some("Léa Rivière".into()),
                300,
                3
            ),
            (2, "noa@recette.test".into(), None, 600, 1)
        ]
    );
    let trouves: Vec<String> = db
        .prepare(
            "SELECT r.address FROM sent_recipient_search s CROSS JOIN sent_recipients r
             ON r.rowid=s.rowid WHERE sent_recipient_search MATCH ?1",
        )?
        .query_map(["account:\"1\" AND {name address}:(\"riv\"*)"], |r| {
            r.get(0)
        })?
        .collect::<rusqlite::Result<_>>()?;
    assert_eq!(trouves, ["lea@recette.test"]);
    // Un compte retiré emporte ses destinataires et leur ligne de recherche.
    db.execute("DELETE FROM accounts WHERE id=2", [])?;
    let lignes: i64 = db.query_row("SELECT count(*) FROM sent_recipient_search", [], |r| {
        r.get(0)
    })?;
    assert_eq!(lignes, 1);
    Ok(())
}
