use axum::{
    Router,
    body::{Body, to_bytes},
    http::{
        HeaderMap, Method, Request, StatusCode,
        header::{CONTENT_LENGTH, CONTENT_TYPE, COOKIE},
    },
};
use ring::digest::{SHA256, digest};
use rusqlite::params;
use serde_json::{Value, json};
use tower::ServiceExt;

use super::{
    nouvel_identifiant,
    quota::{Espace, Quota},
    router,
    stockage::{nom_valide, variante},
};
use crate::{
    Error,
    operations::identifiant,
    test_support::{BOITES_DE_TEST, TestApp},
};

/// Quota d’un banc qu’aucun essai ne remplit : un Mio.
const QUOTA: u64 = 1 << 20;

/// Alice (compte 1) et Bob (compte 2), chacun avec sa session, sous ce quota en octets.
fn banc(quota: u64) -> (TestApp, Router) {
    let app = TestApp::new().unwrap();
    {
        let db = app.db.writer().unwrap();
        db.execute_batch(BOITES_DE_TEST).unwrap();
        for compte in [1u8, 2] {
            db.execute(
                "INSERT INTO sessions VALUES(?1,?2,unixepoch()+3600)",
                params![digest(&SHA256, &[compte; 32]).as_ref(), compte],
            )
            .unwrap();
        }
    }
    let routeur = router(Quota(quota)).with_state(app.db.clone());
    (app, routeur)
}

fn requete(methode: Method, url: &str, compte: u8) -> axum::http::request::Builder {
    Request::builder().method(methode).uri(url).header(
        COOKIE,
        format!("__Host-pli_session={}", hex::encode([compte; 32])),
    )
}

async fn envoyer(routeur: &Router, requete: Request<Body>) -> (StatusCode, HeaderMap, Vec<u8>) {
    let reponse = routeur.clone().oneshot(requete).await.unwrap();
    let statut = reponse.status();
    let entetes = reponse.headers().clone();
    let corps = to_bytes(reponse.into_body(), usize::MAX).await.unwrap();
    (statut, entetes, corps.to_vec())
}

fn lire(corps: &[u8]) -> Value {
    serde_json::from_slice(corps).unwrap_or(Value::Null)
}

async fn json(
    routeur: &Router,
    methode: Method,
    url: &str,
    compte: u8,
    corps: Option<Value>,
) -> (StatusCode, Value) {
    let requete = requete(methode, url, compte)
        .header(CONTENT_TYPE, "application/json")
        .body(corps.map_or_else(Body::empty, |c| Body::from(c.to_string())))
        .unwrap();
    let (statut, _, corps) = envoyer(routeur, requete).await;
    (statut, lire(&corps))
}

/// Importe des octets sous ce nom, encodé en pourcentages comme le fait le navigateur.
async fn importer(
    routeur: &Router,
    compte: u8,
    dossier: Option<&str>,
    nom: &str,
    octets: &[u8],
) -> (StatusCode, Value) {
    let url = dossier.map_or_else(|| "/v1/files".into(), |d| format!("/v1/files?dossier={d}"));
    let requete = requete(Method::POST, &url, compte)
        .header(
            "x-pli-nom",
            percent_encoding::utf8_percent_encode(nom, percent_encoding::NON_ALPHANUMERIC)
                .to_string(),
        )
        .header(CONTENT_TYPE, "application/pdf")
        .header(CONTENT_LENGTH, octets.len())
        .body(Body::from(octets.to_vec()))
        .unwrap();
    let (statut, _, corps) = envoyer(routeur, requete).await;
    (statut, lire(&corps))
}

async fn lister(routeur: &Router, compte: u8, dossier: Option<&str>) -> Value {
    let url = dossier.map_or_else(|| "/v1/files".into(), |d| format!("/v1/files?dossier={d}"));
    let (statut, contenu) = json(routeur, Method::GET, &url, compte, None).await;
    assert_eq!(statut, StatusCode::OK, "{contenu}");
    contenu
}

fn noms(contenu: &Value) -> Vec<&str> {
    contenu["entrees"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["nom"].as_str().unwrap())
        .collect()
}

fn emplacement(app: &TestApp, id: &str) -> std::path::PathBuf {
    app.db.fichiers().join(format!("1/mes-fichiers/{id}"))
}

#[tokio::test]
async fn importe_renomme_deplace_telecharge_puis_supprime_un_fichier_en_suivant_l_espace()
-> Result<(), Error> {
    let (app, routeur) = banc(QUOTA);
    let vide = lister(&routeur, 1, None).await;
    assert_eq!(
        vide,
        json!({"dossier": null, "chemin": [], "entrees": [],
               "espace": {"utilise": 0, "quota": 1 << 20}})
    );
    let (statut, factures) = json(
        &routeur,
        Method::POST,
        "/v1/files/folders",
        1,
        Some(json!({"nom": "Factures"})),
    )
    .await;
    assert_eq!(statut, StatusCode::CREATED);
    assert_eq!(
        (factures["genre"].as_str(), factures["version"].as_i64()),
        (Some("dossier"), Some(1))
    );
    assert_eq!(
        (factures["taille"].as_i64(), factures.get("type")),
        (Some(0), None)
    );
    let dossier = factures["id"].as_str().unwrap().to_string();

    let (statut, fichier) = importer(&routeur, 1, None, "Relevé.pdf", b"contenu du releve").await;
    assert_eq!(statut, StatusCode::CREATED, "{fichier}");
    assert_eq!(fichier["genre"], "fichier");
    assert_eq!(fichier["nom"], "Relevé.pdf");
    assert_eq!(fichier["type"], "application/pdf");
    assert_eq!(fichier["taille"], 17);
    assert_eq!(fichier["version"], 1);
    let id = fichier["id"].as_str().unwrap().to_string();
    assert!(identifiant(&id));
    assert_eq!(std::fs::read(emplacement(&app, &id))?, b"contenu du releve");
    // Les dossiers d’abord, puis les fichiers ; l’espace compte le fichier.
    let racine = lister(&routeur, 1, None).await;
    assert_eq!(noms(&racine), ["Factures", "Relevé.pdf"]);
    assert_eq!(racine["espace"]["utilise"], 17);

    let url = format!("/v1/files/{id}");
    let (statut, renomme) = json(
        &routeur,
        Method::PATCH,
        &url,
        1,
        Some(json!({"nom": " Relevé de décembre.pdf ", "version": 1})),
    )
    .await;
    assert_eq!(statut, StatusCode::OK);
    assert_eq!(
        (renomme["nom"].as_str(), renomme["version"].as_i64()),
        (Some("Relevé de décembre.pdf"), Some(2))
    );
    let (statut, deplace) = json(
        &routeur,
        Method::PATCH,
        &url,
        1,
        Some(json!({"dossier": dossier})),
    )
    .await;
    assert_eq!(statut, StatusCode::OK);
    assert_eq!(deplace["version"], 3);
    assert_eq!(noms(&lister(&routeur, 1, None).await), ["Factures"]);
    let rangee = lister(&routeur, 1, Some(&dossier)).await;
    assert_eq!(noms(&rangee), ["Relevé de décembre.pdf"]);
    assert_eq!(
        rangee["chemin"],
        json!([{"id": dossier, "nom": "Factures"}])
    );
    assert_eq!(rangee["dossier"], json!(dossier));

    let (statut, entetes, octets) = envoyer(
        &routeur,
        requete(Method::GET, &format!("/v1/files/{id}/content"), 1)
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(statut, StatusCode::OK);
    assert_eq!(octets, b"contenu du releve");
    assert_eq!(entetes[CONTENT_TYPE], "application/octet-stream");
    assert_eq!(entetes[CONTENT_LENGTH], "17");
    assert_eq!(
        entetes["content-disposition"],
        "attachment; filename*=UTF-8''Relev%C3%A9%20de%20d%C3%A9cembre%2Epdf"
    );
    assert_eq!(entetes["x-content-type-options"], "nosniff");
    assert_eq!(
        entetes["content-security-policy"],
        "default-src 'none'; sandbox"
    );

    let (statut, _) = json(&routeur, Method::DELETE, &url, 1, None).await;
    assert_eq!(statut, StatusCode::NO_CONTENT);
    assert!(!emplacement(&app, &id).exists());
    let apres = lister(&routeur, 1, Some(&dossier)).await;
    assert_eq!(
        (noms(&apres).len(), apres["espace"]["utilise"].as_i64()),
        (0, Some(0))
    );
    let (statut, refus) = json(&routeur, Method::DELETE, &url, 1, None).await;
    assert_eq!(
        (statut, refus["code"].as_str()),
        (StatusCode::NOT_FOUND, Some("fichier_introuvable"))
    );
    Ok(())
}

#[tokio::test]
async fn donne_un_nom_libre_a_un_fichier_importe_sous_un_nom_pris() -> Result<(), Error> {
    let (_app, routeur) = banc(QUOTA);
    for (nom, attendu) in [
        ("Relevé.pdf", "Relevé.pdf"),
        ("Relevé.pdf", "Relevé (2).pdf"),
        ("Relevé.pdf", "Relevé (3).pdf"),
        ("notes", "notes"),
        ("notes", "notes (2)"),
        (".profil", ".profil"),
        (".profil", ".profil (2)"),
    ] {
        let (statut, entree) = importer(&routeur, 1, None, nom, b"x").await;
        assert_eq!(
            (statut, entree["nom"].as_str()),
            (StatusCode::CREATED, Some(attendu))
        );
    }
    // Un autre compte garde ses propres noms.
    let (_, entree) = importer(&routeur, 2, None, "Relevé.pdf", b"x").await;
    assert_eq!(entree["nom"], "Relevé.pdf");
    Ok(())
}

#[test]
fn une_variante_garde_l_extension_et_tient_en_255_caracteres() {
    assert_eq!(variante("Relevé.pdf", 2), "Relevé (2).pdf");
    assert_eq!(variante("archive.tar.gz", 10), "archive.tar (10).gz");
    assert_eq!(variante("sans-extension", 3), "sans-extension (3)");
    assert_eq!(variante("a.pdf", 2), "a (2).pdf");
    let long = format!("{}.txt", "é".repeat(253));
    let variee = variante(&long, 2);
    assert_eq!(variee.chars().count(), 255);
    assert!(variee.ends_with("é (2).txt"));
}

#[tokio::test]
async fn refuse_un_import_qui_depasse_le_quota_en_disant_l_espace_necessaire() -> Result<(), Error>
{
    let (app, routeur) = banc(10);
    let (statut, _) = importer(&routeur, 1, None, "a.txt", b"123456").await;
    assert_eq!(statut, StatusCode::CREATED);
    let (statut, refus) = importer(&routeur, 1, None, "b.txt", b"789012").await;
    assert_eq!(statut, StatusCode::INSUFFICIENT_STORAGE);
    assert_eq!(refus["code"], "quota_depasse");
    assert_eq!(
        (refus["necessaire"].as_u64(), refus["libre"].as_u64()),
        (Some(6), Some(4))
    );
    assert!(refus["message"].as_str().is_some_and(|m| !m.is_empty()));
    // Le refus n’a rien laissé : ni entrée ni octets.
    assert_eq!(noms(&lister(&routeur, 1, None).await), ["a.txt"]);
    let dossier = app.db.fichiers().join("1/mes-fichiers");
    assert_eq!(std::fs::read_dir(dossier)?.count(), 1);
    // Tout juste à la limite, l’import passe.
    let (statut, _) = importer(&routeur, 1, None, "c.txt", b"7890").await;
    assert_eq!(statut, StatusCode::CREATED);
    assert_eq!(lister(&routeur, 1, None).await["espace"]["utilise"], 10);
    Ok(())
}

#[tokio::test]
async fn compte_les_pieces_des_brouillons_dans_le_quota() -> Result<(), Error> {
    let (app, routeur) = banc(10);
    app.db.writer()?.execute_batch(
        "INSERT INTO drafts(account_id,id,version,identity,recipients,subject,body_text,body_html,updated_at)
         VALUES(1,'b',1,'alice@recette.test','{}','','','',0);
         INSERT INTO draft_attachments(account_id,draft_id,id,name,media_type,size,received,location)
         VALUES(1,'b','p','a.txt','text/plain',8,8,'1/p')",
    )?;
    assert_eq!(lister(&routeur, 1, None).await["espace"]["utilise"], 8);
    let (statut, refus) = importer(&routeur, 1, None, "b.txt", b"123").await;
    assert_eq!(
        (statut, refus["libre"].as_u64()),
        (StatusCode::INSUFFICIENT_STORAGE, Some(2))
    );
    // Bob a son propre espace.
    assert_eq!(lister(&routeur, 2, None).await["espace"]["utilise"], 0);
    Ok(())
}

async fn importer_brut(
    routeur: &Router,
    entetes: &[(&str, &str)],
    corps: &[u8],
) -> (StatusCode, Value) {
    let mut requete = requete(Method::POST, "/v1/files", 1);
    for (nom, valeur) in entetes {
        requete = requete.header(*nom, *valeur);
    }
    let (statut, _, corps) =
        envoyer(routeur, requete.body(Body::from(corps.to_vec())).unwrap()).await;
    (statut, lire(&corps))
}

#[tokio::test]
async fn refuse_un_nom_invalide_une_taille_absente_ou_inexacte() -> Result<(), Error> {
    let (app, routeur) = banc(QUOTA);
    for entetes in [
        vec![("content-length", "1")],
        vec![("x-pli-nom", "a%2Fb"), ("content-length", "1")],
        vec![("x-pli-nom", "%2E%2E"), ("content-length", "1")],
        vec![("x-pli-nom", "%FF"), ("content-length", "1")],
        vec![("x-pli-nom", "%20"), ("content-length", "1")],
    ] {
        let (statut, refus) = importer_brut(&routeur, &entetes, b"x").await;
        assert_eq!(
            (statut, refus["code"].as_str()),
            (StatusCode::UNPROCESSABLE_ENTITY, Some("nom_invalide"))
        );
    }
    let (statut, refus) = importer_brut(&routeur, &[("x-pli-nom", "a")], b"x").await;
    assert_eq!(
        (statut, refus["code"].as_str()),
        (StatusCode::LENGTH_REQUIRED, Some("taille_absente"))
    );
    for (annoncee, envoyes) in [("3", &b"ab"[..]), ("1", &b"ab"[..])] {
        let (statut, refus) = importer_brut(
            &routeur,
            &[("x-pli-nom", "a"), ("content-length", annoncee)],
            envoyes,
        )
        .await;
        assert_eq!(
            (statut, refus["code"].as_str()),
            (StatusCode::BAD_REQUEST, Some("taille_inexacte"))
        );
    }
    // Rien n’est resté des essais refusés.
    assert!(noms(&lister(&routeur, 1, None).await).is_empty());
    let dossier = app.db.fichiers().join("1/mes-fichiers");
    assert_eq!(std::fs::read_dir(&dossier).map(|d| d.count()).ok(), Some(0));
    // Sans type lisible, le fichier est rangé comme des octets.
    for entetes in [
        vec![("x-pli-nom", "sans-type"), ("content-length", "1")],
        vec![
            ("x-pli-nom", "type-faux"),
            ("content-length", "1"),
            ("content-type", "texte"),
        ],
    ] {
        let (statut, entree) = importer_brut(&routeur, &entetes, b"x").await;
        assert_eq!(
            (statut, entree["type"].as_str()),
            (StatusCode::CREATED, Some("application/octet-stream"))
        );
    }
    let (statut, refus) = json(
        &routeur,
        Method::GET,
        "/v1/files?dossier=a&dossier=b",
        1,
        None,
    )
    .await;
    assert_eq!(
        (statut, refus["code"].as_str()),
        (StatusCode::BAD_REQUEST, Some("demande_invalide"))
    );
    Ok(())
}

#[tokio::test]
async fn garde_un_type_de_127_caracteres_et_range_un_type_plus_long_comme_des_octets() {
    let (_app, routeur) = banc(QUOTA);
    let type_limite = format!("application/{}", "x".repeat(115));
    let type_trop_long = format!("{type_limite}x");
    for (nom, media, range) in [
        ("type-limite", type_limite.as_str(), type_limite.as_str()),
        (
            "type-trop-long",
            type_trop_long.as_str(),
            "application/octet-stream",
        ),
    ] {
        let entetes = [
            ("x-pli-nom", nom),
            ("content-length", "1"),
            ("content-type", media),
        ];
        let (statut, entree) = importer_brut(&routeur, &entetes, b"x").await;
        assert_eq!(
            (statut, entree["type"].as_str()),
            (StatusCode::CREATED, Some(range))
        );
    }
}

#[test]
fn un_nom_tient_en_255_caracteres_sans_barre_ni_controle() {
    assert_eq!(nom_valide("  Relevé.pdf "), Some("Relevé.pdf".into()));
    assert_eq!(
        nom_valide(&"é".repeat(255)).map(|n| n.chars().count()),
        Some(255)
    );
    for refuse in ["", "   ", ".", "..", "a/b", "a\\b", "a\nb", "a\u{7}b"] {
        assert_eq!(nom_valide(refuse), None, "{refuse:?}");
    }
    assert_eq!(nom_valide(&"a".repeat(256)), None);
    assert_eq!(nom_valide("..."), Some("...".into()));
}

async fn creer(routeur: &Router, nom: &str, dossier: Option<&str>) -> String {
    let (statut, entree) = json(
        routeur,
        Method::POST,
        "/v1/files/folders",
        1,
        Some(json!({"nom": nom, "dossier": dossier})),
    )
    .await;
    assert_eq!(statut, StatusCode::CREATED, "{entree}");
    entree["id"].as_str().unwrap().to_string()
}

#[tokio::test]
async fn range_un_dossier_ni_en_lui_meme_ni_sous_lui_et_garde_les_noms_uniques() -> Result<(), Error>
{
    let (_app, routeur) = banc(QUOTA);
    let a = creer(&routeur, "A", None).await;
    let b = creer(&routeur, "B", Some(&a)).await;
    creer(&routeur, "C", None).await;
    let modifier = |id: &str, corps: Value| {
        let (routeur, url) = (routeur.clone(), format!("/v1/files/{id}"));
        async move { json(&routeur, Method::PATCH, &url, 1, Some(corps)).await }
    };
    for destination in [json!(a), json!(b), json!("inconnu")] {
        let (statut, refus) = modifier(&a, json!({"dossier": destination})).await;
        assert_eq!(
            (statut, refus["code"].as_str()),
            (
                StatusCode::UNPROCESSABLE_ENTITY,
                Some("destination_invalide")
            )
        );
    }
    let (statut, refus) = modifier(&a, json!({"nom": "C"})).await;
    assert_eq!(
        (statut, refus["code"].as_str()),
        (StatusCode::CONFLICT, Some("nom_pris"))
    );
    let (statut, refus) = modifier(&a, json!({"nom": "D", "version": 7})).await;
    assert_eq!(
        (statut, refus["code"].as_str()),
        (StatusCode::CONFLICT, Some("version_perimee"))
    );
    let (statut, refus) = modifier(&a, json!({"nom": "a/b"})).await;
    assert_eq!(
        (statut, refus["code"].as_str()),
        (StatusCode::UNPROCESSABLE_ENTITY, Some("nom_invalide"))
    );
    let (statut, refus) = modifier("inconnu", json!({"nom": "D"})).await;
    assert_eq!(
        (statut, refus["code"].as_str()),
        (StatusCode::NOT_FOUND, Some("fichier_introuvable"))
    );
    let (statut, refus) = modifier(&a, json!({"nom": "D", "autre": "x"})).await;
    assert_eq!(
        (statut, refus["code"].as_str()),
        (StatusCode::BAD_REQUEST, Some("demande_invalide"))
    );
    // Sans nouveau nom ni dossier, le même nom au même endroit avance seulement la version.
    let (statut, meme) = modifier(&b, json!({})).await;
    assert_eq!(
        (statut, meme["nom"].as_str(), meme["version"].as_i64()),
        (StatusCode::OK, Some("B"), Some(2))
    );
    assert_eq!(noms(&lister(&routeur, 1, Some(&a)).await), ["B"]);
    // « dossier » nul ramène à la racine ; un nom pris à la destination est refusé.
    creer(&routeur, "B", None).await;
    let (statut, refus) = modifier(&b, json!({"dossier": null})).await;
    assert_eq!(
        (statut, refus["code"].as_str()),
        (StatusCode::CONFLICT, Some("nom_pris"))
    );
    let (statut, remonte) = modifier(&b, json!({"dossier": null, "nom": "B bis"})).await;
    assert_eq!(
        (statut, remonte["version"].as_i64()),
        (StatusCode::OK, Some(3))
    );
    assert_eq!(
        noms(&lister(&routeur, 1, None).await),
        ["A", "B", "B bis", "C"]
    );
    assert!(noms(&lister(&routeur, 1, Some(&a)).await).is_empty());
    Ok(())
}

#[tokio::test]
async fn cree_un_dossier_seulement_dans_un_dossier_connu_et_sous_un_nom_libre() -> Result<(), Error>
{
    let (_app, routeur) = banc(QUOTA);
    creer(&routeur, "Factures", None).await;
    for (corps, statut, code) in [
        (json!({"nom": "Factures"}), StatusCode::CONFLICT, "nom_pris"),
        (
            json!({"nom": "Notes", "dossier": "inconnu"}),
            StatusCode::NOT_FOUND,
            "dossier_introuvable",
        ),
        (
            json!({"nom": "a/b"}),
            StatusCode::UNPROCESSABLE_ENTITY,
            "nom_invalide",
        ),
        (
            json!({"nom": "Notes", "autre": "x"}),
            StatusCode::BAD_REQUEST,
            "demande_invalide",
        ),
    ] {
        let (obtenu, refus) =
            json(&routeur, Method::POST, "/v1/files/folders", 1, Some(corps)).await;
        assert_eq!((obtenu, refus["code"].as_str()), (statut, Some(code)));
    }
    let (statut, refus) = json(&routeur, Method::GET, "/v1/files?dossier=inconnu", 1, None).await;
    assert_eq!(
        (statut, refus["code"].as_str()),
        (StatusCode::NOT_FOUND, Some("dossier_introuvable"))
    );
    let (statut, refus) = importer(&routeur, 1, Some("inconnu"), "a.txt", b"x").await;
    assert_eq!(
        (statut, refus["code"].as_str()),
        (StatusCode::NOT_FOUND, Some("dossier_introuvable"))
    );
    Ok(())
}

#[tokio::test]
async fn supprime_un_dossier_avec_tout_ce_qu_il_contient() -> Result<(), Error> {
    let (app, routeur) = banc(QUOTA);
    let a = creer(&routeur, "A", None).await;
    let b = creer(&routeur, "B", Some(&a)).await;
    let (_, f1) = importer(&routeur, 1, Some(&a), "un.txt", b"12").await;
    let (_, f2) = importer(&routeur, 1, Some(&b), "deux.txt", b"345").await;
    let (_, garde) = importer(&routeur, 1, None, "garde.txt", b"6").await;
    assert_eq!(lister(&routeur, 1, None).await["espace"]["utilise"], 6);
    let (statut, _) = json(&routeur, Method::DELETE, &format!("/v1/files/{a}"), 1, None).await;
    assert_eq!(statut, StatusCode::NO_CONTENT);
    for fichier in [&f1, &f2] {
        assert!(!emplacement(&app, fichier["id"].as_str().unwrap()).exists());
    }
    assert!(emplacement(&app, garde["id"].as_str().unwrap()).exists());
    let racine = lister(&routeur, 1, None).await;
    assert_eq!(
        (noms(&racine), racine["espace"]["utilise"].as_i64()),
        (vec!["garde.txt"], Some(1))
    );
    Ok(())
}

#[tokio::test]
async fn tient_les_fichiers_d_un_compte_hors_de_portee_d_un_autre() -> Result<(), Error> {
    let (_app, routeur) = banc(QUOTA);
    let dossier = creer(&routeur, "Privé", None).await;
    let (_, fichier) = importer(&routeur, 1, Some(&dossier), "secret.txt", b"confidentiel").await;
    let id = fichier["id"].as_str().unwrap();
    let (statut, _, octets) = envoyer(
        &routeur,
        requete(Method::GET, &format!("/v1/files/{id}/content"), 2)
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(statut, StatusCode::NOT_FOUND);
    assert!(!String::from_utf8_lossy(&octets).contains("confidentiel"));
    for (methode, corps) in [
        (Method::PATCH, Some(json!({"nom": "pris.txt"}))),
        (Method::DELETE, None),
    ] {
        let (statut, refus) = json(&routeur, methode, &format!("/v1/files/{id}"), 2, corps).await;
        assert_eq!(
            (statut, refus["code"].as_str()),
            (StatusCode::NOT_FOUND, Some("fichier_introuvable"))
        );
    }
    let (statut, refus) = json(
        &routeur,
        Method::GET,
        &format!("/v1/files?dossier={dossier}"),
        2,
        None,
    )
    .await;
    assert_eq!(
        (statut, refus["code"].as_str()),
        (StatusCode::NOT_FOUND, Some("dossier_introuvable"))
    );
    let (statut, _) = importer(&routeur, 2, Some(&dossier), "intrus.txt", b"x").await;
    assert_eq!(statut, StatusCode::NOT_FOUND);
    // Le fichier d’Alice est intact, et Bob ne voit rien.
    assert_eq!(
        noms(&lister(&routeur, 1, Some(&dossier)).await),
        ["secret.txt"]
    );
    assert!(noms(&lister(&routeur, 2, None).await).is_empty());
    let (statut, _) = json(&routeur, Method::GET, "/v1/files", 0, None).await;
    assert_eq!(statut, StatusCode::UNAUTHORIZED);
    Ok(())
}

#[test]
fn le_quota_se_regle_en_mio_de_1_a_1048576() {
    for (valeur, attendu) in [
        (None, 1024),
        (Some(""), 1024),
        (Some("1"), 1),
        (Some("1048576"), 1_048_576),
    ] {
        assert_eq!(Quota::parse(valeur).unwrap(), Quota(attendu * 1024 * 1024));
    }
    for refusee in ["0", "1048577", "un", "-1"] {
        assert_eq!(
            Quota::parse(Some(refusee)).err().map(|e| e.to_string()),
            Some("WEBMAIL_FILES_QUOTA_MB doit être un entier de 1 à 1048576.".into())
        );
    }
}

#[test]
fn l_espace_libre_ne_descend_pas_sous_zero() {
    let espace = Espace {
        utilise: 6,
        quota: 10,
    };
    assert_eq!(espace.libre(), 4);
    assert!(!espace.manque(4));
    assert!(espace.manque(5));
    let depasse = Espace {
        utilise: 12,
        quota: 10,
    };
    assert_eq!(depasse.libre(), 0);
    assert!(depasse.manque(1));
    assert!(!depasse.manque(0));
}

#[test]
fn un_identifiant_neuf_a_la_forme_d_un_uuid_v4() -> Result<(), Error> {
    let (un, deux) = (nouvel_identifiant()?, nouvel_identifiant()?);
    assert_ne!(un, deux);
    for id in [un, deux] {
        assert!(identifiant(&id), "{id}");
        assert_eq!(&id[14..15], "4");
        assert!("89ab".contains(&id[19..20]), "{id}");
    }
    Ok(())
}
