use std::sync::Arc;

use rcgen::generate_simple_self_signed;
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader},
    net::TcpListener,
    task::JoinHandle,
};
use tokio_rustls::{
    TlsAcceptor, TlsConnector,
    rustls::{
        ClientConfig, RootCertStore, ServerConfig,
        pki_types::{PrivateKeyDer, PrivatePkcs8KeyDer},
    },
};

use super::{Action, Api, Condition, Filtre, Refus, fausse::FausseApi};

mod absence;
mod kdrive;

const JETON: &str = "jeton-de-test";
const HEBERGEMENT: i64 = 4242;

/// La fausse API, servie sur un port libre, et son adresse.
async fn fausse() -> (FausseApi, String) {
    let api = FausseApi::new(JETON, HEBERGEMENT);
    let ecoute = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let url = format!("http://{}", ecoute.local_addr().unwrap());
    let routeur = api.router();
    tokio::spawn(async move { axum::serve(ecoute, routeur).await });
    (api, url)
}

fn client(url: &str) -> Api {
    Api::new(url, true).unwrap()
}

fn regle(nom: &str, expediteur: &str, dossier: &str) -> Filtre {
    Filtre {
        name: nom.into(),
        is_enabled: true,
        has_all_of: true,
        conditions: vec![Condition {
            property: "from".into(),
            operator: "contains".into(),
            value: expediteur.into(),
        }],
        actions: vec![Action {
            kind: "move".into(),
            value: Some(dossier.into()),
        }],
    }
}

fn noms(filtres: &[Filtre]) -> Vec<&str> {
    filtres.iter().map(|f| f.name.as_str()).collect()
}

#[tokio::test]
async fn cree_modifie_active_reordonne_et_supprime_les_regles_d_une_boite() {
    let (fausse, url) = fausse().await;
    let api = client(&url);
    let boite = api.boite(HEBERGEMENT, "alice", JETON);
    assert_eq!(boite.lister().await, Ok(vec![]));
    let factures = regle("Factures", "factures@", "Factures");
    let lettres = regle("Lettres", "lettres@", "Archives/Lettres");
    boite.creer(&factures).await.unwrap();
    boite.creer(&lettres).await.unwrap();
    assert_eq!(
        boite.lister().await,
        Ok(vec![factures.clone(), lettres.clone()])
    );
    // Une autre boîte du même Service Mail garde ses propres règles.
    assert_eq!(
        api.boite(HEBERGEMENT, "bob", JETON).lister().await,
        Ok(vec![])
    );

    let mut courrier = lettres.clone();
    courrier.name = "Courrier".into();
    courrier.has_all_of = false;
    assert_ne!(
        courrier.has_all_of, lettres.has_all_of,
        "la modification change aussi l’exigence des conditions"
    );
    courrier.conditions.push(Condition {
        property: "subject".into(),
        operator: "not contains".into(),
        value: "publicité".into(),
    });
    boite.modifier("Lettres", &courrier).await.unwrap();
    boite.activer("Factures", false).await.unwrap();
    boite
        .reordonner(&["Courrier".into(), "Factures".into()])
        .await
        .unwrap();
    let mut eteinte = factures.clone();
    eteinte.is_enabled = false;
    assert_eq!(
        fausse.filtres("alice"),
        vec![courrier.clone(), eteinte.clone()]
    );
    assert_eq!(boite.lister().await, Ok(vec![courrier, eteinte.clone()]));
    boite.activer("Factures", true).await.unwrap();
    assert_eq!(fausse.filtres("alice")[1], factures);

    boite.supprimer("Courrier").await.unwrap();
    assert_eq!(noms(&fausse.filtres("alice")), ["Factures"]);
}

#[tokio::test]
async fn nomme_chaque_refus_de_l_hebergeur() {
    let (fausse, url) = fausse().await;
    let api = client(&url);
    let boite = api.boite(HEBERGEMENT, "alice", JETON);
    let factures = regle("Factures", "factures@", "Factures");
    boite.creer(&factures).await.unwrap();

    let intrus = api.boite(HEBERGEMENT, "alice", "autre-jeton");
    assert_eq!(intrus.lister().await, Err(Refus::Jeton));
    let ailleurs = api.boite(HEBERGEMENT + 1, "alice", JETON);
    assert_eq!(ailleurs.lister().await, Err(Refus::Introuvable));
    assert_eq!(
        boite.activer("Inconnue", false).await,
        Err(Refus::Introuvable)
    );
    assert_eq!(boite.supprimer("Inconnue").await, Err(Refus::Introuvable));
    let homonyme = regle("Factures", "autre@", "Factures");
    assert_eq!(boite.creer(&homonyme).await, Err(Refus::Regle));
    let mut sans_dossier = regle("Sans dossier", "x@", "");
    sans_dossier.actions[0].value = None;
    assert_eq!(boite.creer(&sans_dossier).await, Err(Refus::Regle));
    let mut inconnue = regle("Taille", "x@", "Factures");
    inconnue.conditions[0].property = "taille".into();
    assert_eq!(boite.creer(&inconnue).await, Err(Refus::Regle));
    // Un ordre qui oublie une règle est refusé et ne perd rien.
    let lettres = regle("Lettres", "lettres@", "Lettres");
    boite.creer(&lettres).await.unwrap();
    assert_eq!(
        boite.reordonner(&["Lettres".into()]).await,
        Err(Refus::Regle)
    );
    assert_eq!(
        boite
            .reordonner(&["Lettres".into(), "Lettres".into()])
            .await,
        Err(Refus::Regle)
    );
    assert_eq!(
        fausse.filtres("alice"),
        vec![factures.clone(), lettres.clone()]
    );

    // Sans le droit « Gérer les règles », la lecture reste permise, pas l’écriture.
    fausse.accorder(false);
    assert_eq!(boite.activer("Factures", false).await, Err(Refus::Droit));
    assert_eq!(boite.supprimer("Factures").await, Err(Refus::Droit));
    assert_eq!(
        noms(&boite.lister().await.unwrap()),
        ["Factures", "Lettres"]
    );
    assert_eq!(fausse.filtres("alice"), vec![factures, lettres]);
}

#[tokio::test]
async fn refuse_une_modification_homonyme_ou_invalide_et_toute_ecriture_sans_le_droit() {
    let (fausse, url) = fausse().await;
    let api = client(&url);
    let boite = api.boite(HEBERGEMENT, "alice", JETON);
    let factures = regle("Factures", "factures@", "Factures");
    let lettres = regle("Lettres", "lettres@", "Lettres");
    boite.creer(&factures).await.unwrap();
    boite.creer(&lettres).await.unwrap();
    // Une règle modifiée garde son nom, mais ne prend pas celui d’une autre.
    let mut elargie = factures.clone();
    elargie.conditions[0].value = "facture".into();
    boite.modifier("Factures", &elargie).await.unwrap();
    let mut homonyme = lettres.clone();
    homonyme.name = "Factures".into();
    assert_eq!(
        boite.modifier("Lettres", &homonyme).await,
        Err(Refus::Regle)
    );
    let mut sans_dossier = lettres.clone();
    sans_dossier.actions[0].value = None;
    assert_eq!(
        boite.modifier("Lettres", &sans_dossier).await,
        Err(Refus::Regle)
    );
    // Sans le droit « Gérer les règles », ni modification ni nouvel ordre.
    fausse.accorder(false);
    let mut courrier = lettres.clone();
    courrier.name = "Courrier".into();
    assert_eq!(
        boite.modifier("Lettres", &courrier).await,
        Err(Refus::Droit)
    );
    assert_eq!(
        boite
            .reordonner(&["Lettres".into(), "Factures".into()])
            .await,
        Err(Refus::Droit)
    );
    assert_eq!(fausse.filtres("alice"), vec![elargie, lettres]);
}

#[test]
fn classe_les_autres_statuts() {
    assert_eq!(Refus::du_statut(400), Refus::Regle);
    assert_eq!(Refus::du_statut(422), Refus::Regle);
    assert_eq!(Refus::du_statut(429), Refus::Cadence);
    assert_eq!(Refus::du_statut(500), Refus::Indisponible);
    assert_eq!(Refus::du_statut(302), Refus::Indisponible);
}

#[tokio::test]
async fn nomme_la_boite_et_la_regle_dans_l_adresse_sans_rien_perdre() {
    let (fausse, url) = fausse().await;
    let api = client(&url);
    let boite = api.boite(HEBERGEMENT, "jean+pli.é", JETON);
    let nom = "Reçus & notes / 2026 ?";
    boite.creer(&regle(nom, "a@", "Reçus")).await.unwrap();
    assert_eq!(noms(&fausse.filtres("jean+pli.é")), [nom]);
    boite.supprimer(nom).await.unwrap();
    assert_eq!(fausse.filtres("jean+pli.é"), vec![]);
}

/// Un serveur d’une seule connexion : il lit la requête puis répond ces octets tels quels.
/// Il rend la ligne de requête et les en-têtes lus, chacun suivi de CRLF.
fn serveur_brut(
    ecoute: TcpListener,
    tls: Option<TlsAcceptor>,
    reponse: Vec<u8>,
) -> JoinHandle<String> {
    async fn servir<F: AsyncRead + AsyncWrite + Unpin>(flux: F, reponse: Vec<u8>) -> String {
        let mut lignes = BufReader::new(flux).lines();
        let mut lu = String::new();
        // Les en-têtes s’arrêtent à la première ligne vide.
        while let Some(ligne) = lignes.next_line().await.unwrap() {
            if ligne.is_empty() {
                break;
            }
            lu.push_str(&ligne);
            lu.push_str("\r\n");
        }
        let mut flux = lignes.into_inner().into_inner();
        flux.write_all(&reponse).await.unwrap();
        flux.shutdown().await.unwrap();
        lu
    }
    tokio::spawn(async move {
        let (flux, _) = ecoute.accept().await.unwrap();
        match tls {
            Some(tls) => servir(tls.accept(flux).await.unwrap(), reponse).await,
            None => servir(flux, reponse).await,
        }
    })
}

fn reponse(statut: &str, corps: &[u8]) -> Vec<u8> {
    let mut octets = format!(
        "HTTP/1.1 {statut}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n",
        corps.len()
    )
    .into_bytes();
    octets.extend_from_slice(corps);
    octets
}

const LISTE: &str = r#"{"result":"success","data":{"prevent_script":false,"use_scripts":false,
"scripts":[],"filters":[{"name":"Factures","is_enabled":false,"has_all_of":true,
"conditions":[{"property":"from","operator":"contains","value":"factures@"}],
"actions":[{"type":"flag_seen","value":null}],"template_id":48116}],"script":"","templates":[]}}"#;

/// Un certificat de test pour `localhost`, son serveur TLS et un client qui ne connaît que lui.
fn tls_de_test() -> (TlsAcceptor, TlsConnector) {
    let certificat = generate_simple_self_signed(vec!["localhost".into()]).unwrap();
    let cle = PrivateKeyDer::from(PrivatePkcs8KeyDer::from(
        certificat.signing_key.serialize_der(),
    ));
    let serveur = ServerConfig::builder()
        .with_no_client_auth()
        .with_single_cert(vec![certificat.cert.der().clone()], cle)
        .unwrap();
    let mut racines = RootCertStore::empty();
    racines.add(certificat.cert.der().clone()).unwrap();
    let client = ClientConfig::builder()
        .with_root_certificates(racines)
        .with_no_client_auth();
    (
        TlsAcceptor::from(Arc::new(serveur)),
        TlsConnector::from(Arc::new(client)),
    )
}

#[tokio::test]
async fn joint_l_hebergeur_en_tls_avec_le_jeton_dans_l_en_tete_seulement() {
    let (serveur, client) = tls_de_test();
    let ecoute = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = ecoute.local_addr().unwrap().port();
    let requete = serveur_brut(ecoute, Some(serveur), reponse("200 OK", LISTE.as_bytes()));
    let api = Api::avec_tls(&format!("https://localhost:{port}/relais/"), false, client).unwrap();
    let filtres = api.boite(77, "alice", JETON).lister().await.unwrap();
    assert_eq!(
        filtres,
        vec![Filtre {
            name: "Factures".into(),
            is_enabled: false,
            has_all_of: true,
            conditions: vec![Condition {
                property: "from".into(),
                operator: "contains".into(),
                value: "factures@".into(),
            }],
            actions: vec![Action {
                kind: "flag_seen".into(),
                value: None,
            }],
        }]
    );
    let requete = requete.await.unwrap().to_ascii_lowercase();
    assert!(
        requete.starts_with(
            "get /relais/1/mail_hostings/77/mailboxes/alice/auth/filters http/1.1\r\n"
        ),
        "{requete}"
    );
    assert!(
        requete.contains(&format!("\r\nhost: localhost:{port}\r\n")),
        "{requete}"
    );
    assert!(
        requete.contains("\r\nauthorization: bearer jeton-de-test\r\n"),
        "{requete}"
    );
    assert!(
        requete.contains("\r\naccept: application/json\r\n"),
        "{requete}"
    );
    assert!(!requete.contains("content-type"), "{requete}");
}

#[tokio::test]
async fn envoie_chaque_ecriture_en_json() {
    let ecoute = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let url = format!("http://{}", ecoute.local_addr().unwrap());
    let requete = serveur_brut(
        ecoute,
        None,
        reponse("200 OK", br#"{"result":"success","data":true}"#),
    );
    let api = client(&url);
    api.boite(HEBERGEMENT, "alice", JETON)
        .supprimer("Factures")
        .await
        .unwrap();
    let requete = requete.await.unwrap().to_ascii_lowercase();
    assert!(
        requete.starts_with(
            "delete /1/mail_hostings/4242/mailboxes/alice/auth/filters?name=factures http/1.1\r\n"
        ),
        "{requete}"
    );
    assert!(
        requete.contains("\r\ncontent-type: application/json\r\n"),
        "{requete}"
    );
    assert!(requete.contains("\r\ncontent-length: 2\r\n"), "{requete}");
}

#[tokio::test]
async fn refuse_un_certificat_que_la_plateforme_ne_reconnait_pas() {
    let (serveur, _) = tls_de_test();
    let ecoute = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let port = ecoute.local_addr().unwrap().port();
    let _serveur = serveur_brut(ecoute, Some(serveur), reponse("200 OK", LISTE.as_bytes()));
    let api = Api::new(&format!("https://localhost:{port}"), false).unwrap();
    assert_eq!(
        api.boite(77, "alice", JETON).lister().await,
        Err(Refus::Indisponible)
    );
}

async fn reponse_brute(statut: &str, corps: &[u8]) -> Result<Vec<Filtre>, Refus> {
    let ecoute = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let url = format!("http://{}", ecoute.local_addr().unwrap());
    let _serveur = serveur_brut(ecoute, None, reponse(statut, corps));
    client(&url).boite(1, "alice", JETON).lister().await
}

#[tokio::test]
async fn tient_l_hebergeur_pour_indisponible_sur_une_reponse_inattendue() {
    assert_eq!(
        reponse_brute("429 Too Many Requests", b"{}").await,
        Err(Refus::Cadence)
    );
    assert_eq!(
        reponse_brute("200 OK", b"<html>maintenance</html>").await,
        Err(Refus::Indisponible)
    );
    // Au-delà d’un mébioctet, la réponse n’est pas lue.
    let mut enorme = LISTE.as_bytes().to_vec();
    enorme.resize((1 << 20) + 1, b' ');
    assert_eq!(
        reponse_brute("200 OK", &enorme).await,
        Err(Refus::Indisponible)
    );
    enorme.truncate(1 << 20);
    assert_eq!(
        reponse_brute("200 OK", &enorme).await.map(|f| f.len()),
        Ok(1)
    );
    // Personne n’écoute plus à cette adresse.
    let ecoute = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let url = format!("http://{}", ecoute.local_addr().unwrap());
    drop(ecoute);
    assert_eq!(
        client(&url).boite(1, "alice", JETON).lister().await,
        Err(Refus::Indisponible)
    );
}

#[tokio::test(start_paused = true)]
async fn abandonne_un_hebergeur_muet() {
    let ecoute = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let url = format!("http://{}", ecoute.local_addr().unwrap());
    let _muet = tokio::spawn(async move {
        let (_flux, _) = ecoute.accept().await.unwrap();
        std::future::pending::<()>().await
    });
    let debut = tokio::time::Instant::now();
    assert_eq!(
        client(&url).boite(1, "alice", JETON).lister().await,
        Err(Refus::Indisponible)
    );
    // L’horloge suspendue saute droit au délai de dix secondes.
    assert_eq!(debut.elapsed(), std::time::Duration::from_secs(10));
}

#[test]
fn n_accepte_que_https_ou_le_bouclage_des_tests() {
    assert!(Api::new("https://api.infomaniak.com", false).is_ok());
    assert!(Api::new("http://127.0.0.1:9000", true).is_ok());
    assert!(Api::new("http://127.0.0.1:9000", false).is_err());
    assert!(Api::new("http://api.infomaniak.com", true).is_err());
}
