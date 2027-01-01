use super::*;
use crate::{
    lecture::rendu,
    test_support::{alice_et_bob, appeler},
};
use axum::http::{Method, StatusCode};
use serde_json::{Value, json};

fn cache() -> Arc<Relais> {
    Arc::new(Relais {
        places: Semaphore::new(1),
        cache: Mutex::default(),
    })
}

const URL: &str = "https://images.test/logo.png";

fn remplir(relais: &Relais, url: &str) {
    relais.garder(
        1,
        url.into(),
        &Photo {
            mime: "image/png",
            octets: Bytes::from_static(b"image"),
        },
        Duration::from_secs(60),
    );
}

#[tokio::test]
async fn la_copie_est_propre_a_la_boite_et_expire() {
    let relais = cache();
    let compte = 1;
    remplir(&relais, URL);
    for rang in 0..24 {
        remplir(&relais, &format!("{URL}?page={rang}"));
    }
    let derniere = format!("{URL}?page=23");
    let maintenant = Instant::now();
    assert_eq!(relais.cache.lock().unwrap().len(), 24);
    // La plus ancienne a été évincée. Même si toutes les places réseau
    // sont occupées, la boîte propriétaire peut encore lire la plus récente.
    let _occupee = relais.places.try_acquire().unwrap();
    assert!(relais.trouver(compte, URL, maintenant).is_none());
    assert!(relais.lire(compte, derniere.clone()).await.is_some());
    assert!(relais.trouver(2, &derniere, maintenant).is_none());
    assert!(relais.trouver(compte, "autre", maintenant).is_none());
    let limite = relais.cache.lock().unwrap().front().unwrap().echeance;
    assert!(limite <= maintenant + Duration::from_secs(60));
    assert!(relais.trouver(compte, &derniere, limite).is_none());
}

#[tokio::test]
async fn ne_sert_que_les_references_de_la_lettre_de_cette_boite() {
    let app = alice_et_bob();
    let relais = cache();
    remplir(&relais, URL);
    let routeur = Router::new()
        .route("/images/{id}/{numero}", post(servir))
        .layer(Extension(relais))
        .with_state(app.db.clone());
    app.db
        .writer()
        .unwrap()
        .execute_batch(
            "INSERT INTO messages(account_id,folder_id,uidvalidity,uid,thread_id,sender_name,
             sender_address,recipients,subject,received_at,flags,size,has_attachments,snippet)
         VALUES (1,1,1,7,'fil','Léa','lea@recette.test','{}','Plan',1,'[]',20,0,'');",
        )
        .unwrap();
    let (contenu, ..) = rendu::analyser(b"Content-Type: text/html\r\n\r\n<img src=\"https://images.test/logo.png\"><img src=\"http://127.0.0.1/x\">").unwrap();
    stockage::conserver(&app.db, 1, Cle::lire("1-1-7").unwrap(), &contenu, &[], "").unwrap();
    let chemin = "/images/1-1-7/0";
    let lire = |c, boite, valeur| appeler(&routeur, Method::POST, c, boite, Some(valeur));
    assert_eq!(lire(chemin, 1, Value::Null).await.0, StatusCode::OK);
    assert_eq!(lire(chemin, 2, Value::Null).await.0, StatusCode::NOT_FOUND);
    assert_eq!(
        lire(chemin, 1, json!({"url":"https://autre.test"})).await.0,
        StatusCode::UNPROCESSABLE_ENTITY
    );
    for autre in [
        "/images/1-1-7/1",
        "/images/1-1-7/3",
        "/images/1-1-8/0",
        "/images/inconnu/0",
    ] {
        assert_eq!(lire(autre, 1, Value::Null).await.0, StatusCode::NOT_FOUND);
    }
}
