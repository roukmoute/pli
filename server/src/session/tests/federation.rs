//! Connexion fédérée. Un faux fournisseur OpenID Connect signe ses jetons d’identité en
//! ES256 ; une fausse messagerie accepte le secret de chaque boîte, sauf pour les adresses
//! qu’elle refuse.
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};

use axum::{
    Form,
    extract::State as Etat,
    http::header::{AUTHORIZATION, LOCATION},
    routing::{get, post},
};
use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD as B64},
};
use ring::{
    rand::SystemRandom,
    signature::{ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair, KeyPair},
};

use tokio::sync::mpsc;

use super::*;
use crate::test_support::Journal;

const ADMIN: &str = "jeton-admin-fictif";
const CLIENT: &str = "pli";
const SECRET_CLIENT: &str = "secret-client-fictif";
const RETOUR: &str = "https://pli.example/api/v1/federation/retour";
const BOB: &str = "bob@recette.test";
const CAROL: &str = "carol@recette.test";

/// Ce que le faux fournisseur change au prochain jeton d’identité.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Alteration {
    Aucune,
    Nonce,
    Audience,
    Emetteur,
    Signature,
    Echu,
}

struct Code {
    nonce: String,
    defi: String,
    sujet: String,
}

#[derive(Default)]
struct Registre {
    codes: HashMap<String, Code>,
    alteration: Option<Alteration>,
}

#[derive(Clone)]
struct FauxFournisseur {
    url: String,
    registre: Arc<Mutex<Registre>>,
    cle: Arc<EcdsaKeyPair>,
    autre: Arc<EcdsaKeyPair>,
}

fn paire() -> EcdsaKeyPair {
    let alea = SystemRandom::new();
    let pkcs8 = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &alea).unwrap();
    EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, pkcs8.as_ref(), &alea).unwrap()
}

fn maintenant() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs() as i64
}

impl FauxFournisseur {
    async fn demarrer() -> Self {
        let ecoute = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let faux = Self {
            url: format!("http://{}", ecoute.local_addr().unwrap()),
            registre: Default::default(),
            cle: Arc::new(paire()),
            autre: Arc::new(paire()),
        };
        let routes = axum::Router::new()
            .route("/.well-known/openid-configuration", get(decouverte))
            .route("/jwks", get(cles))
            .route("/token", post(jeton))
            .with_state(faux.clone());
        tokio::spawn(async move { axum::serve(ecoute, routes).await.unwrap() });
        faux
    }

    fn alterer(&self, alteration: Alteration) {
        self.registre.lock().unwrap().alteration = Some(alteration);
    }

    fn signer(&self, code: &Code, alteration: Alteration) -> String {
        let heure = maintenant();
        let mut revendications = json!({
            "iss": self.url, "sub": code.sujet, "aud": CLIENT, "iat": heure,
            "exp": heure + 300, "nonce": code.nonce,
            "email": format!("{}@recette.test", code.sujet),
        });
        match alteration {
            Alteration::Nonce => revendications["nonce"] = json!("un-autre-nonce"),
            Alteration::Audience => revendications["aud"] = json!("un-autre-client"),
            Alteration::Emetteur => revendications["iss"] = json!("https://autre.example"),
            Alteration::Echu => {
                revendications["iat"] = json!(heure - 900);
                revendications["exp"] = json!(heure - 600);
            }
            Alteration::Aucune | Alteration::Signature => {}
        }
        let entete = B64.encode(json!({"alg": "ES256", "kid": "k1", "typ": "JWT"}).to_string());
        let signe = format!("{entete}.{}", B64.encode(revendications.to_string()));
        let cle = match alteration {
            Alteration::Signature => &self.autre,
            _ => &self.cle,
        };
        let signature = cle.sign(&SystemRandom::new(), signe.as_bytes()).unwrap();
        format!("{signe}.{}", B64.encode(signature.as_ref()))
    }

    /// Ce que ferait le fournisseur après l’authentification de `sujet` : un code lié au
    /// nonce et au défi PKCE de l’adresse d’autorisation. Rend le code et le `state`.
    fn autoriser(&self, adresse: &str, sujet: &str) -> (String, String) {
        let url = openidconnect::url::Url::parse(adresse).unwrap();
        assert_eq!(
            url.as_str().split('?').next(),
            Some(&*format!("{}/authorize", self.url))
        );
        let p: HashMap<String, String> = url.query_pairs().into_owned().collect();
        assert_eq!(p["response_type"], "code");
        assert_eq!(p["client_id"], CLIENT);
        assert_eq!(p["redirect_uri"], RETOUR);
        assert_eq!(p["code_challenge_method"], "S256");
        assert_eq!(p["scope"], "openid email");
        assert!(p["state"].len() >= 16 && p["nonce"].len() >= 16);
        let code = format!("code-{}", p["state"]);
        self.registre.lock().unwrap().codes.insert(
            code.clone(),
            Code {
                nonce: p["nonce"].clone(),
                defi: p["code_challenge"].clone(),
                sujet: sujet.into(),
            },
        );
        (code, p["state"].clone())
    }
}

async fn decouverte(Etat(f): Etat<FauxFournisseur>) -> axum::Json<Value> {
    axum::Json(json!({
        "issuer": f.url,
        "authorization_endpoint": format!("{}/authorize", f.url),
        "token_endpoint": format!("{}/token", f.url),
        "jwks_uri": format!("{}/jwks", f.url),
        "response_types_supported": ["code"],
        "subject_types_supported": ["public"],
        "id_token_signing_alg_values_supported": ["ES256"],
        "code_challenge_methods_supported": ["S256"],
    }))
}

async fn cles(Etat(f): Etat<FauxFournisseur>) -> axum::Json<Value> {
    let point = f.cle.public_key().as_ref();
    axum::Json(json!({"keys": [{
        "kty": "EC", "crv": "P-256", "kid": "k1", "use": "sig", "alg": "ES256",
        "x": B64.encode(&point[1..33]), "y": B64.encode(&point[33..65]),
    }]}))
}

async fn jeton(
    Etat(f): Etat<FauxFournisseur>,
    entetes: HeaderMap,
    Form(champs): Form<HashMap<String, String>>,
) -> Response {
    let refus = |statut, code: &str| (statut, axum::Json(json!({"error": code}))).into_response();
    let attendu = format!(
        "Basic {}",
        STANDARD.encode(format!("{CLIENT}:{SECRET_CLIENT}"))
    );
    if entetes.get(AUTHORIZATION).and_then(|v| v.to_str().ok()) != Some(&attendu) {
        return refus(StatusCode::UNAUTHORIZED, "invalid_client");
    }
    let champ = |nom: &str| champs.get(nom).map(String::as_str);
    if champ("grant_type") != Some("authorization_code") || champ("redirect_uri") != Some(RETOUR) {
        return refus(StatusCode::BAD_REQUEST, "invalid_request");
    }
    let defi = B64.encode(ring::digest::digest(
        &ring::digest::SHA256,
        champ("code_verifier").unwrap_or_default().as_bytes(),
    ));
    let mut registre = f.registre.lock().unwrap();
    // Un vérificateur qui ne répond pas au défi laisse le code à son autorisation.
    let code = champ("code")
        .filter(|c| registre.codes.get(*c).is_some_and(|code| code.defi == defi))
        .and_then(|c| registre.codes.remove(c));
    let Some(code) = code else {
        return refus(StatusCode::BAD_REQUEST, "invalid_grant");
    };
    let alteration = registre.alteration.unwrap_or(Alteration::Aucune);
    drop(registre);
    axum::Json(json!({
        "access_token": "acces-fictif", "token_type": "Bearer", "expires_in": 300,
        "id_token": f.signer(&code, alteration),
    }))
    .into_response()
}

/// Une messagerie qui accepte tout secret, sauf pour les adresses de `refusees`. Une boîte
/// connectée garde sa connexion : la messagerie lit la commande suivante, puis se tait. Elle
/// rapporte chaque échange : la commande de connexion et la suivante, vide quand le client
/// ferme sans rien demander d’autre.
fn messagerie(
    ecoute: TcpListener,
    refusees: Arc<Mutex<Vec<String>>>,
    rapports: mpsc::UnboundedSender<(String, String)>,
) {
    tokio::spawn(async move {
        while let Ok((socket, _)) = ecoute.accept().await {
            let (refusees, rapports) = (refusees.clone(), rapports.clone());
            tokio::spawn(async move {
                let Ok(tls) = tls_acceptor().accept(socket).await else {
                    return;
                };
                let mut io = BufReader::new(tls);
                let mut ligne = String::new();
                if io.write_all(b"* OK recette\r\n").await.is_err()
                    || io.read_line(&mut ligne).await.is_err()
                {
                    return;
                }
                let (tag, commande) = ligne.trim_end().split_once(' ').unwrap_or_default();
                let refus = refusees
                    .lock()
                    .unwrap()
                    .iter()
                    .any(|a| commande.contains(&**a));
                let reponse = match refus {
                    true => format!("{tag} NO [AUTHENTICATIONFAILED] refus\r\n"),
                    false => format!("{tag} OK connecté\r\n"),
                };
                let _ = io.write_all(reponse.as_bytes()).await;
                let _ = io.flush().await;
                let mut suite = String::new();
                let _ = tokio::time::timeout(ATTENTE_MAX, io.read_line(&mut suite)).await;
                let _ = rapports.send((commande.to_owned(), suite.trim_end().to_owned()));
            });
        }
    });
}

struct Banc {
    app: TestApp,
    routeur: Router,
    fournisseur: FauxFournisseur,
    refusees: Arc<Mutex<Vec<String>>>,
    rapports: tokio::sync::Mutex<mpsc::UnboundedReceiver<(String, String)>>,
}

/// Réponse d’une navigation : statut, cible d’une redirection, cookies posés et corps.
struct Navigation {
    statut: StatusCode,
    lieu: Option<String>,
    cookies: Vec<String>,
    corps: Value,
}

impl Navigation {
    /// Le couple `nom=valeur` du cookie `nom` posé par la réponse.
    fn cookie(&self, nom: &str) -> Option<String> {
        self.cookies
            .iter()
            .find(|c| c.starts_with(&format!("{nom}=")))
            .map(|c| c.split(';').next().unwrap().to_owned())
    }

    fn attributs(&self, nom: &str) -> String {
        let cookie = self
            .cookies
            .iter()
            .find(|c| c.starts_with(&format!("{nom}=")));
        cookie.unwrap().split_once(';').unwrap().1.to_owned()
    }
}

impl Banc {
    /// Alice gère sa boîte principale et celle de Bob ; Carol a son propre profil.
    async fn nouveau() -> Result<Self, Error> {
        let app = TestApp::new()?;
        let routeur = crate::http::router(
            app.db.clone(),
            crate::AdminConfig::new(Some(ADMIN.into()), true),
            config(),
        )?;
        let ecoute = TcpListener::bind("127.0.0.1:0").await?;
        add_profile(&app, ecoute.local_addr()?.port(), true)?;
        let refusees = Arc::default();
        let (rapporter, rapports) = mpsc::unbounded_channel();
        messagerie(ecoute, Arc::clone(&refusees), rapporter);
        let cle = config().key.unwrap();
        let db = app.db.writer()?;
        db.execute_batch("INSERT INTO users VALUES(1),(2);")?;
        for (id, profil, adresse) in [(1, 1, ALICE), (2, 1, BOB), (3, 2, CAROL)] {
            let secret = encrypt(&cle, 1, adresse, PASS.into())?;
            db.execute(
                "INSERT INTO accounts(id,user_id,server_profile_id,address,encrypted_secret)
                 VALUES(?1,?2,1,?3,?4)",
                rusqlite::params![id, profil, adresse, secret],
            )?;
            db.execute("INSERT INTO inbox_markers VALUES(?1,1,1)", [id])?;
        }
        drop(db);
        Ok(Self {
            app,
            routeur,
            fournisseur: FauxFournisseur::demarrer().await,
            refusees,
            rapports: rapports.into(),
        })
    }

    async fn appel(
        &self,
        methode: Method,
        uri: &str,
        cookies: &[&str],
        corps: Option<Value>,
    ) -> Navigation {
        let mut requete = Request::builder().method(methode).uri(uri);
        if !cookies.is_empty() {
            requete = requete.header(COOKIE, cookies.join("; "));
        }
        if uri.starts_with("/api/admin/") {
            requete = requete.header(AUTHORIZATION, format!("Bearer {ADMIN}"));
        }
        let corps = match corps {
            Some(json) => {
                requete = requete.header("content-type", "application/json");
                Body::from(json.to_string())
            }
            None => Body::empty(),
        };
        let reponse = self
            .routeur
            .clone()
            .oneshot(requete.body(corps).unwrap())
            .await
            .unwrap();
        let entetes = reponse.headers();
        let lieu = entetes
            .get(LOCATION)
            .map(|v| v.to_str().unwrap().to_owned());
        let cookies = entetes
            .get_all(SET_COOKIE)
            .iter()
            .map(|v| v.to_str().unwrap().to_owned())
            .collect();
        let statut = reponse.status();
        let octets = to_bytes(reponse.into_body(), 1 << 16).await.unwrap();
        Navigation {
            statut,
            lieu,
            cookies,
            corps: serde_json::from_slice(&octets).unwrap_or(Value::Null),
        }
    }

    fn reglage(&self, creation: bool) -> Value {
        json!({
            "emetteur": self.fournisseur.url, "client": CLIENT, "secret": SECRET_CLIENT,
            "libelle": "Dex de recette", "retour": RETOUR, "creation": creation,
        })
    }

    async fn regler(&self, creation: bool) {
        let reponse = self
            .appel(
                Method::PUT,
                "/api/admin/v1/federation",
                &[],
                Some(self.reglage(creation)),
            )
            .await;
        assert_eq!(reponse.statut, StatusCode::OK, "{}", reponse.corps);
    }

    /// Commence une connexion depuis la page de connexion (ou les réglages d’une session) et
    /// rend l’adresse d’autorisation et le cookie de la tentative.
    async fn commencer(&self, requete: &str, cookies: &[&str]) -> (String, String) {
        let debut = self.appel(Method::GET, requete, cookies, None).await;
        assert_eq!(debut.statut, StatusCode::SEE_OTHER);
        // Le retour arrive du site du fournisseur : le cookie de la tentative doit l’y suivre.
        assert_eq!(
            debut.attributs("__Host-pli_federation"),
            " Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=600"
        );
        let tentative = debut.cookie("__Host-pli_federation").unwrap();
        (debut.lieu.unwrap(), tentative)
    }

    /// Un parcours complet de `sujet` jusqu’au retour du fournisseur.
    async fn connecter(&self, requete: &str, cookies: &[&str], sujet: &str) -> Navigation {
        let (adresse, tentative) = self.commencer(requete, cookies).await;
        let (code, state) = self.fournisseur.autoriser(&adresse, sujet);
        let retour = format!("/api/v1/federation/retour?code={code}&state={state}");
        self.appel(Method::GET, &retour, &[&tentative], None).await
    }

    /// Le fournisseur réglé, l’identité d’Alice liée à son profil : la politique envers une
    /// identité inconnue n’y joue aucun rôle.
    async fn alice_liee(&self) -> Result<(), Error> {
        self.regler(false).await;
        self.lier("alice", 1)
    }

    fn lier(&self, sujet: &str, profil: i64) -> Result<(), Error> {
        self.app.db.writer()?.execute(
            "INSERT INTO federated_identities VALUES(?1,?2,?3)",
            rusqlite::params![self.fournisseur.url, sujet, profil],
        )?;
        Ok(())
    }

    /// Les `n` prochains échanges de la messagerie, rangés par adresse : la commande qui a
    /// suivi la connexion de chaque boîte, vide si le client a fermé sans rien demander.
    async fn echanges(&self, n: usize) -> Result<Vec<(&'static str, String)>, Error> {
        let mut rapports = self.rapports.lock().await;
        let mut echanges = Vec::new();
        for _ in 0..n {
            let (connexion, suite) = tokio::time::timeout(ATTENTE_MAX, rapports.recv())
                .await?
                .ok_or("messagerie arrêtée")?;
            let adresse = [ALICE, BOB, CAROL]
                .into_iter()
                .find(|a| connexion.contains(a))
                .ok_or("connexion d’une boîte inconnue")?;
            echanges.push((adresse, suite));
        }
        echanges.sort();
        Ok(echanges)
    }

    fn compter(&self, table: &str) -> Result<i64, Error> {
        Ok(self
            .app
            .db
            .reader()?
            .query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))?)
    }

    /// Une session ouverte par le secret de la boîte `compte`, comme après une connexion.
    fn session(&self, compte: i64) -> Result<String, Error> {
        let jeton = Token::generate()?;
        let adresse: String = self.app.db.reader()?.query_row(
            "SELECT address FROM accounts WHERE id=?1",
            [compte],
            |r| r.get(0),
        )?;
        store::open(
            &mut *self.app.db.writer()?,
            compte,
            adresse,
            &jeton,
            None,
            300,
        )?;
        Ok(format!("{COOKIE_NAME}={}", jeton.encode()))
    }
}

#[tokio::test]
async fn sans_fournisseur_la_connexion_reste_inchangee() -> Result<(), Error> {
    let banc = Banc::nouveau().await?;
    let annonce = banc
        .appel(Method::GET, "/api/v1/federation", &[], None)
        .await;
    assert_eq!((annonce.statut, annonce.corps), (StatusCode::OK, json!({})));
    let debut = banc
        .appel(Method::GET, "/api/v1/federation/debut", &[], None)
        .await;
    assert_eq!(debut.statut, StatusCode::SEE_OTHER);
    assert_eq!(debut.lieu.as_deref(), Some("/?federation=indisponible"));
    assert!(debut.cookies.is_empty());
    let vue = banc
        .appel(Method::GET, "/api/admin/v1/federation", &[], None)
        .await;
    assert_eq!(vue.corps, json!({"fournisseur": null}));
    Ok(())
}

#[tokio::test]
async fn l_administration_regle_le_fournisseur_sans_jamais_rendre_son_secret() -> Result<(), Error>
{
    let banc = Banc::nouveau().await?;
    let url = "/api/admin/v1/federation";
    let mut reglage = banc.reglage(true);
    let refus = |corps: Value| banc.appel(Method::PUT, url, &[], Some(corps));
    for (champ, valeur, code) in [
        ("libelle", json!(" "), "reglage_invalide"),
        ("libelle", json!("x".repeat(41)), "reglage_invalide"),
        ("client", json!(""), "reglage_invalide"),
        (
            "emetteur",
            json!("ftp://127.0.0.1/dex"),
            "emetteur_invalide",
        ),
        (
            "emetteur",
            json!("http://idp.example/dex"),
            "emetteur_invalide",
        ),
        (
            "retour",
            json!("https://pli.example/autre"),
            "retour_invalide",
        ),
        (
            "retour",
            json!("http://pli.example/api/v1/federation/retour"),
            "retour_invalide",
        ),
        ("retour", json!(format!("{RETOUR}?x=1")), "retour_invalide"),
        (
            "emetteur",
            json!(format!("{}/autre", banc.fournisseur.url)),
            "fournisseur_injoignable",
        ),
    ] {
        let mut faux = reglage.clone();
        faux[champ] = valeur;
        let reponse = refus(faux).await;
        assert_eq!(reponse.statut, StatusCode::UNPROCESSABLE_ENTITY, "{champ}");
        assert_eq!(reponse.corps["code"], code, "{champ}");
    }
    reglage["secret"] = json!("");
    assert_eq!(refus(reglage.clone()).await.corps["code"], "secret_requis");
    let mut inconnu = reglage.clone();
    inconnu["inconnu"] = json!(1);
    assert_eq!(refus(inconnu).await.corps["code"], "reglage_invalide");
    // Le retour d’un webmail local peut rester en clair ; le libellé compte ses caractères.
    reglage["retour"] = json!("http://localhost:5173/api/v1/federation/retour");
    reglage["libelle"] = json!("é".repeat(40));
    reglage["secret"] = json!(SECRET_CLIENT);
    let enregistre = refus(reglage.clone()).await;
    assert_eq!(enregistre.statut, StatusCode::OK);
    let mut attendu = reglage.clone();
    attendu.as_object_mut().unwrap().remove("secret");
    assert_eq!(enregistre.corps, json!({ "fournisseur": attendu }));
    let scelle: Vec<u8> = banc.app.db.reader()?.query_row(
        "SELECT encrypted_secret FROM federation_provider",
        [],
        |r| r.get(0),
    )?;
    assert!(
        !scelle
            .windows(SECRET_CLIENT.len())
            .any(|w| w == SECRET_CLIENT.as_bytes())
    );
    // Sans secret, le même émetteur et le même client gardent le leur.
    reglage["retour"] = json!(RETOUR);
    reglage["libelle"] = json!("Dex");
    reglage["creation"] = json!(false);
    reglage.as_object_mut().unwrap().remove("secret");
    assert_eq!(refus(reglage.clone()).await.statut, StatusCode::OK);
    let lu = banc.appel(Method::GET, url, &[], None).await;
    assert_eq!(lu.corps, json!({ "fournisseur": reglage }));
    // La politique envers une identité inconnue change elle aussi.
    assert_ne!(
        lu.corps["fournisseur"]["creation"],
        enregistre.corps["fournisseur"]["creation"]
    );
    banc.lier("alice", 1)?;
    let session = banc
        .connecter("/api/v1/federation/debut", &[], "alice")
        .await;
    assert_eq!(session.lieu.as_deref(), Some("/"));
    let annonce = banc
        .appel(Method::GET, "/api/v1/federation", &[], None)
        .await;
    assert_eq!(annonce.corps, json!({"fournisseur": {"libelle": "Dex"}}));
    let retrait = banc.appel(Method::DELETE, url, &[], None).await;
    assert_eq!(retrait.statut, StatusCode::NO_CONTENT);
    assert_eq!(
        banc.appel(Method::GET, url, &[], None).await.corps,
        json!({"fournisseur": null})
    );
    let annonce = banc
        .appel(Method::GET, "/api/v1/federation", &[], None)
        .await;
    assert_eq!(annonce.corps, json!({}));
    // Les identités liées attendent le retour du fournisseur.
    assert_eq!(banc.compter("federated_identities")?, 1);
    Ok(())
}

#[tokio::test]
async fn une_identite_liee_ouvre_son_profil_et_signale_la_boite_a_reconnecter() -> Result<(), Error>
{
    let banc = Banc::nouveau().await?;
    banc.alice_liee().await?;
    banc.refusees.lock().unwrap().push(BOB.into());
    let ouverture = banc
        .connecter("/api/v1/federation/debut", &[], "alice")
        .await;
    assert_eq!(ouverture.statut, StatusCode::SEE_OTHER);
    assert_eq!(ouverture.lieu.as_deref(), Some("/"));
    // Hors appareil de confiance, le navigateur oublie la session à sa fermeture.
    assert_eq!(
        ouverture.attributs(COOKIE_NAME),
        " Path=/; Secure; HttpOnly; SameSite=Strict"
    );
    assert_eq!(
        ouverture.attributs("__Host-pli_federation"),
        " Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0"
    );
    let session = ouverture.cookie(COOKIE_NAME).unwrap();
    let vue = banc.appel(Method::GET, URL, &[&session], None).await;
    assert_eq!(vue.corps["address"], ALICE);
    assert_eq!(vue.corps["plusieurs_boites"], true);
    assert_eq!(
        vue.corps["a_reconnecter"],
        json!([{"id": 2, "adresse": BOB}])
    );
    let boites = banc
        .appel(Method::GET, "/api/v1/accounts", &[&session], None)
        .await;
    assert_eq!(
        boites.corps,
        json!({"boites": [
            {"id": 1, "adresse": ALICE},
            {"id": 2, "adresse": BOB, "a_reconnecter": true},
        ], "gestion": true,"administrateur":true})
    );
    // La boîte de Carol, d’un autre profil, n’a pas été vérifiée.
    let refus: Vec<i64> = banc
        .app
        .db
        .reader()?
        .prepare("SELECT account_id FROM mailbox_secret_refusals")?
        .query_map([], |r| r.get(0))?
        .collect::<Result<_, _>>()?;
    assert_eq!(refus, [2]);
    // Chaque boîte vérifiée ferme sa connexion sans rien demander d’autre.
    assert_eq!(
        banc.echanges(2).await?,
        [(ALICE, String::new()), (BOB, String::new())]
    );
    // La messagerie accepte de nouveau le secret de Bob : la connexion suivante l’efface, et
    // la boîte, qui attendait une nouvelle authentification, reprend avec cette connexion.
    banc.refusees.lock().unwrap().clear();
    let confiance = banc
        .connecter("/api/v1/federation/debut?confiance=1", &[], "alice")
        .await;
    let echanges = banc.echanges(2).await?;
    let [(ALICE, fermee), (BOB, reprise)] = &echanges[..] else {
        panic!("{echanges:?}");
    };
    assert_eq!(fermee, "");
    assert_ne!(reprise, "");
    assert_eq!(
        confiance.attributs(COOKIE_NAME),
        " Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=300"
    );
    let session = confiance.cookie(COOKIE_NAME).unwrap();
    let boites = banc
        .appel(Method::GET, "/api/v1/accounts", &[&session], None)
        .await;
    assert_eq!(boites.corps["boites"][1], json!({"id": 2, "adresse": BOB}));
    let vue = banc.appel(Method::GET, URL, &[&session], None).await;
    assert_eq!(vue.corps.get("a_reconnecter"), None);
    assert_eq!(banc.compter("sessions")?, 2);
    assert_eq!(banc.compter("federation_attempts")?, 0);
    Ok(())
}

#[tokio::test]
async fn une_identite_inconnue_est_refusee_ou_attend_sa_premiere_boite() -> Result<(), Error> {
    let banc = Banc::nouveau().await?;
    banc.regler(false).await;
    let refus = banc
        .connecter("/api/v1/federation/debut", &[], "dana")
        .await;
    assert_eq!(refus.lieu.as_deref(), Some("/?federation=inconnue"));
    assert_eq!(refus.cookie(COOKIE_NAME), None);
    assert_eq!(banc.compter("federation_pending")?, 0);
    banc.regler(true).await;
    let attente = banc
        .connecter("/api/v1/federation/debut", &[], "dana")
        .await;
    assert_eq!(attente.lieu.as_deref(), Some("/?federation=a_rattacher"));
    assert_eq!(attente.cookie(COOKIE_NAME), None);
    assert_eq!(
        attente.attributs("__Host-pli_rattachement"),
        " Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=600"
    );
    let jeton = attente.cookie("__Host-pli_rattachement").unwrap();
    let annonce = banc
        .appel(Method::GET, "/api/v1/federation", &[&jeton], None)
        .await;
    assert_eq!(
        annonce.corps,
        json!({"fournisseur": {"libelle": "Dex de recette", "attente": "dana@recette.test"}})
    );
    // La boîte de Bob est secondaire : l’identité ouvrirait tout le profil d’Alice.
    let secondaire = banc
        .appel(Method::POST, URL, &[&jeton], Some(credentials(BOB)))
        .await;
    assert_eq!(secondaire.statut, StatusCode::FORBIDDEN);
    assert_eq!(secondaire.corps["code"], "rattachement_principal");
    assert_eq!(banc.compter("federation_pending")?, 1);
    let principale = banc
        .appel(Method::POST, URL, &[&jeton], Some(credentials(CAROL)))
        .await;
    assert_eq!(principale.statut, StatusCode::OK);
    assert_eq!(principale.corps["address"], CAROL);
    assert_eq!(
        principale.attributs("__Host-pli_rattachement"),
        " Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0"
    );
    assert!(principale.cookie(COOKIE_NAME).is_some());
    assert_eq!(banc.compter("federation_pending")?, 0);
    let ouverture = banc
        .connecter("/api/v1/federation/debut", &[], "dana")
        .await;
    assert_eq!(ouverture.lieu.as_deref(), Some("/"));
    let session = ouverture.cookie(COOKIE_NAME).unwrap();
    assert_eq!(
        banc.appel(Method::GET, URL, &[&session], None).await.corps["address"],
        CAROL
    );
    // Sans identité en attente, la connexion par secret ne pose aucun cookie de plus.
    let simple = banc
        .appel(Method::POST, URL, &[], Some(credentials(ALICE)))
        .await;
    assert_eq!(simple.cookies.len(), 1);
    // Abandonner efface l’identité en attente.
    let autre = banc
        .connecter("/api/v1/federation/debut", &[], "erin")
        .await;
    let jeton = autre.cookie("__Host-pli_rattachement").unwrap();
    let abandon = banc
        .appel(
            Method::DELETE,
            "/api/v1/federation/attente",
            &[&jeton],
            None,
        )
        .await;
    assert_eq!(abandon.statut, StatusCode::NO_CONTENT);
    assert_eq!(
        abandon.attributs("__Host-pli_rattachement"),
        " Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0"
    );
    assert_eq!(banc.compter("federation_pending")?, 0);
    // Le cookie resté dans le navigateur ne rattache plus rien ; la réponse l’efface.
    let apres = banc
        .appel(Method::POST, URL, &[&jeton], Some(credentials(ALICE)))
        .await;
    assert_eq!(apres.statut, StatusCode::OK);
    assert_eq!(
        apres.attributs("__Host-pli_rattachement"),
        " Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0"
    );
    assert_eq!(banc.compter("federated_identities")?, 1);
    // Une identité en attente échoit.
    let tardive = banc
        .connecter("/api/v1/federation/debut", &[], "fred")
        .await;
    let jeton = tardive.cookie("__Host-pli_rattachement").unwrap();
    banc.app
        .db
        .writer()?
        .execute("UPDATE federation_pending SET expires_at=unixepoch()", [])?;
    let annonce = banc
        .appel(Method::GET, "/api/v1/federation", &[&jeton], None)
        .await;
    assert_eq!(
        annonce.corps,
        json!({"fournisseur": {"libelle": "Dex de recette"}})
    );
    let echue = banc
        .appel(Method::POST, URL, &[&jeton], Some(credentials(ALICE)))
        .await;
    assert_eq!(echue.statut, StatusCode::OK);
    assert_eq!(banc.compter("federated_identities")?, 1);
    Ok(())
}

fn retour(code: &str, state: &str) -> String {
    format!("/api/v1/federation/retour?code={code}&state={state}")
}

#[tokio::test]
async fn un_etat_du_secret_non_enregistre_se_signale_au_journal() -> Result<(), Error> {
    let banc = Banc::nouveau().await?;
    banc.alice_liee().await?;
    banc.refusees.lock().unwrap().push(BOB.into());
    banc.app
        .db
        .writer()?
        .execute("ALTER TABLE mailbox_secret_refusals RENAME TO ailleurs", [])?;
    let journal = Journal::ouvrir();
    let ouverture = banc
        .connecter("/api/v1/federation/debut", &[], "alice")
        .await;
    assert_eq!(ouverture.lieu.as_deref(), Some("/"));
    // Ni le refus du secret de Bob ni la connexion d’Alice ne s’inscrivent : le journal le dit.
    let texte = journal.texte();
    for compte in [1, 2] {
        let trace = format!("État du secret de la boîte non enregistré account_id={compte}");
        assert!(texte.contains(&trace), "{texte}");
    }
    Ok(())
}

#[tokio::test]
async fn un_retour_falsifie_rejoue_ou_echu_est_refuse() -> Result<(), Error> {
    let banc = Banc::nouveau().await?;
    banc.alice_liee().await?;
    let debut = "/api/v1/federation/debut";
    let refusee = |n: &Navigation| {
        assert_eq!(n.statut, StatusCode::SEE_OTHER);
        assert_eq!(n.lieu.as_deref(), Some("/?federation=refusee"));
        assert_eq!(n.cookie(COOKIE_NAME), None);
    };
    // Le jeton d’identité doit venir du fournisseur, pour ce client, avec le nonce envoyé.
    for alteration in [
        Alteration::Nonce,
        Alteration::Audience,
        Alteration::Emetteur,
        Alteration::Signature,
        Alteration::Echu,
    ] {
        banc.fournisseur.alterer(alteration);
        let reponse = banc.connecter(debut, &[], "alice").await;
        assert_eq!(
            reponse.lieu.as_deref(),
            Some("/?federation=refusee"),
            "{alteration:?}"
        );
        assert_eq!(reponse.cookie(COOKIE_NAME), None, "{alteration:?}");
    }
    banc.fournisseur.alterer(Alteration::Aucune);
    // Sans cookie, avec le cookie d’une autre tentative, ou sans state : refusé.
    let (adresse, tentative) = banc.commencer(debut, &[]).await;
    let (code, state) = banc.fournisseur.autoriser(&adresse, "alice");
    let (_, autre) = banc.commencer(debut, &[]).await;
    refusee(
        &banc
            .appel(Method::GET, &retour(&code, &state), &[], None)
            .await,
    );
    refusee(
        &banc
            .appel(Method::GET, &retour(&code, &state), &[&autre], None)
            .await,
    );
    let sans_state = format!("/api/v1/federation/retour?code={code}");
    refusee(
        &banc
            .appel(Method::GET, &sans_state, &[&tentative], None)
            .await,
    );
    // Le code d’une autre autorisation n’a pas le défi PKCE de cette tentative.
    let (adresse_b, tentative_b) = banc.commencer(debut, &[]).await;
    let (code_b, _) = banc.fournisseur.autoriser(&adresse_b, "alice");
    refusee(
        &banc
            .appel(Method::GET, &retour(&code_b, &state), &[&tentative], None)
            .await,
    );
    // La tentative a servi : même le bon code ne l’ouvre plus.
    refusee(
        &banc
            .appel(Method::GET, &retour(&code, &state), &[&tentative], None)
            .await,
    );
    // Le code détourné reste à sa propre tentative, qui ouvre toujours la session.
    let state_b = tentative_b.split_once('=').unwrap().1;
    let ouverte = banc
        .appel(
            Method::GET,
            &retour(&code_b, state_b),
            &[&tentative_b],
            None,
        )
        .await;
    assert_eq!(ouverte.lieu.as_deref(), Some("/"));
    let session = ouverte.cookie(COOKIE_NAME).unwrap();
    banc.app.db.writer()?.execute("DELETE FROM sessions", [])?;
    assert_eq!(
        banc.appel(Method::GET, URL, &[&session], None).await.statut,
        StatusCode::UNAUTHORIZED
    );
    // Une tentative échue ne s’ouvre plus.
    let (adresse, tentative) = banc.commencer(debut, &[]).await;
    let (code, state) = banc.fournisseur.autoriser(&adresse, "alice");
    banc.app
        .db
        .writer()?
        .execute("UPDATE federation_attempts SET expires_at=unixepoch()", [])?;
    refusee(
        &banc
            .appel(Method::GET, &retour(&code, &state), &[&tentative], None)
            .await,
    );
    // Sans code, ou après un refus chez le fournisseur. Le state reconnu, la tentative a servi.
    let (_, tentative) = banc.commencer(debut, &[]).await;
    let state = tentative.split_once('=').unwrap().1.to_owned();
    let sans_code = format!("/api/v1/federation/retour?state={state}");
    let tentatives = banc.compter("federation_attempts")?;
    refusee(
        &banc
            .appel(Method::GET, &sans_code, &[&tentative], None)
            .await,
    );
    assert_eq!(banc.compter("federation_attempts")?, tentatives - 1);
    let (_, tentative) = banc.commencer(debut, &[]).await;
    let state = tentative.split_once('=').unwrap().1.to_owned();
    let refus = format!("/api/v1/federation/retour?error=access_denied&state={state}");
    let annulee = banc.appel(Method::GET, &refus, &[&tentative], None).await;
    assert_eq!(annulee.lieu.as_deref(), Some("/?federation=annulee"));
    assert_eq!(banc.compter("sessions")?, 0);
    Ok(())
}

#[tokio::test]
async fn un_fournisseur_injoignable_ou_qui_refuse_le_client_ne_connecte_personne()
-> Result<(), Error> {
    let banc = Banc::nouveau().await?;
    banc.alice_liee().await?;
    // Le fournisseur ne connaît pas cette adresse de retour.
    let (adresse, tentative) = banc.commencer("/api/v1/federation/debut", &[]).await;
    let (code, state) = banc.fournisseur.autoriser(&adresse, "alice");
    let executer = |requete: &str| -> Result<(), Error> {
        banc.app.db.writer()?.execute(requete, [])?;
        Ok(())
    };
    executer("UPDATE federation_provider SET redirect_uri='https://pli.example/retour'")?;
    let refus = banc
        .appel(Method::GET, &retour(&code, &state), &[&tentative], None)
        .await;
    assert_eq!(refus.lieu.as_deref(), Some("/?federation=refusee"));
    executer(&format!(
        "UPDATE federation_provider SET redirect_uri='{RETOUR}'"
    ))?;
    // La base ne répond plus au retour : rien ne dit que la tentative venait d’une session.
    let (adresse, tentative) = banc.commencer("/api/v1/federation/debut", &[]).await;
    let (code, state) = banc.fournisseur.autoriser(&adresse, "alice");
    executer("ALTER TABLE federation_attempts RENAME TO ailleurs")?;
    let panne = banc
        .appel(Method::GET, &retour(&code, &state), &[&tentative], None)
        .await;
    assert_eq!(panne.lieu.as_deref(), Some("/?federation=indisponible"));
    executer("ALTER TABLE ailleurs RENAME TO federation_attempts")?;
    // Le fournisseur ne connaît plus ce secret client.
    let (adresse, tentative) = banc.commencer("/api/v1/federation/debut", &[]).await;
    let (code, state) = banc.fournisseur.autoriser(&adresse, "alice");
    banc.app.db.writer()?.execute(
        "UPDATE federation_provider SET encrypted_secret=?1",
        [sceller_secret_client(
            &config().key.unwrap(),
            &banc.fournisseur.url,
            CLIENT,
            "autre".into(),
        )?],
    )?;
    let refus = banc
        .appel(Method::GET, &retour(&code, &state), &[&tentative], None)
        .await;
    assert_eq!(refus.lieu.as_deref(), Some("/?federation=refusee"));
    // Un émetteur qui ne répond plus.
    executer("UPDATE federation_provider SET issuer='http://127.0.0.1:9'")?;
    let debut = banc
        .appel(Method::GET, "/api/v1/federation/debut", &[], None)
        .await;
    assert_eq!(debut.lieu.as_deref(), Some("/?federation=indisponible"));
    assert_eq!(banc.compter("sessions")?, 0);
    Ok(())
}

#[tokio::test]
async fn une_session_de_gestion_rattache_puis_detache_son_identite() -> Result<(), Error> {
    let banc = Banc::nouveau().await?;
    banc.regler(false).await;
    let alice = banc.session(1)?;
    let annonce = banc
        .appel(Method::GET, "/api/v1/federation", &[&alice], None)
        .await;
    assert_eq!(
        annonce.corps,
        json!({"fournisseur": {"libelle": "Dex de recette", "rattachee": false}})
    );
    let lien = banc
        .connecter("/api/v1/federation/debut?rattacher=1", &[&alice], "alice")
        .await;
    assert_eq!(lien.lieu.as_deref(), Some("/reglages?federation=rattachee"));
    assert_eq!(lien.cookie(COOKIE_NAME), None);
    let annonce = banc
        .appel(Method::GET, "/api/v1/federation", &[&alice], None)
        .await;
    assert_eq!(annonce.corps["fournisseur"]["rattachee"], true);
    // Relier la même identité ne change rien ; une autre session ne peut pas la prendre.
    let encore = banc
        .connecter("/api/v1/federation/debut?rattacher=1", &[&alice], "alice")
        .await;
    assert_eq!(
        encore.lieu.as_deref(),
        Some("/reglages?federation=rattachee")
    );
    let carol = banc.session(3)?;
    let vol = banc
        .connecter("/api/v1/federation/debut?rattacher=1", &[&carol], "alice")
        .await;
    assert_eq!(vol.lieu.as_deref(), Some("/reglages?federation=deja_liee"));
    assert_eq!(banc.compter("federated_identities")?, 1);
    // La session de la boîte secondaire de Bob ne gère pas le profil.
    let bob = banc.session(2)?;
    let refus = banc
        .appel(
            Method::GET,
            "/api/v1/federation/debut?rattacher=1",
            &[&bob],
            None,
        )
        .await;
    assert_eq!(refus.lieu.as_deref(), Some("/reglages?federation=refusee"));
    let sans = banc
        .appel(
            Method::GET,
            "/api/v1/federation/debut?rattacher=1",
            &[],
            None,
        )
        .await;
    assert_eq!(sans.lieu.as_deref(), Some("/reglages?federation=refusee"));
    let annonce = banc
        .appel(Method::GET, "/api/v1/federation", &[&bob], None)
        .await;
    assert_eq!(
        annonce.corps,
        json!({"fournisseur": {"libelle": "Dex de recette"}})
    );
    // La session expire entre le départ et le retour : rien n’est lié.
    let (adresse, tentative) = banc
        .commencer("/api/v1/federation/debut?rattacher=1", &[&carol])
        .await;
    let (code, state) = banc.fournisseur.autoriser(&adresse, "carol");
    banc.app
        .db
        .writer()?
        .execute("DELETE FROM sessions WHERE account_id=3", [])?;
    let retour = format!("/api/v1/federation/retour?code={code}&state={state}");
    let perdue = banc.appel(Method::GET, &retour, &[&tentative], None).await;
    assert_eq!(perdue.lieu.as_deref(), Some("/reglages?federation=refusee"));
    // Détacher.
    let interdit = banc
        .appel(Method::DELETE, "/api/v1/federation/identite", &[&bob], None)
        .await;
    assert_eq!(interdit.statut, StatusCode::FORBIDDEN);
    let expiree = banc
        .appel(Method::DELETE, "/api/v1/federation/identite", &[], None)
        .await;
    assert_eq!(expiree.statut, StatusCode::UNAUTHORIZED);
    let detache = banc
        .appel(
            Method::DELETE,
            "/api/v1/federation/identite",
            &[&alice],
            None,
        )
        .await;
    assert_eq!(detache.statut, StatusCode::NO_CONTENT);
    assert_eq!(banc.compter("federated_identities")?, 0);
    let inconnue = banc
        .connecter("/api/v1/federation/debut", &[], "alice")
        .await;
    assert_eq!(inconnue.lieu.as_deref(), Some("/?federation=inconnue"));
    Ok(())
}

#[tokio::test]
async fn une_boite_se_reconnecte_sans_changer_la_boite_active() -> Result<(), Error> {
    let banc = Banc::nouveau().await?;
    let alice = banc.session(1)?;
    banc.app.db.writer()?.execute(
        "INSERT INTO mailbox_secret_refusals VALUES(2, unixepoch())",
        [],
    )?;
    let url = "/api/v1/accounts/2/secret";
    let secret = |mot: &str| Some(json!({"password": mot}));
    banc.refusees.lock().unwrap().push(BOB.into());
    let refus = banc.appel(Method::PUT, url, &[&alice], secret(PASS)).await;
    assert_eq!(refus.statut, StatusCode::UNAUTHORIZED);
    assert_eq!(refus.corps["code"], "identifiants_invalides");
    let illisible = banc.appel(Method::PUT, url, &[&alice], None).await;
    assert_eq!(illisible.statut, StatusCode::UNAUTHORIZED);
    banc.refusees.lock().unwrap().clear();
    let sans_session = banc.appel(Method::PUT, url, &[], secret(PASS)).await;
    assert_eq!(sans_session.statut, StatusCode::UNAUTHORIZED);
    // La boîte de Carol n’est pas dans cette session.
    let autre = banc
        .appel(
            Method::PUT,
            "/api/v1/accounts/3/secret",
            &[&alice],
            secret(PASS),
        )
        .await;
    assert_eq!(autre.statut, StatusCode::FORBIDDEN);
    let fait = banc.appel(Method::PUT, url, &[&alice], secret(PASS)).await;
    assert_eq!(fait.statut, StatusCode::NO_CONTENT);
    let boites = banc
        .appel(Method::GET, "/api/v1/accounts", &[&alice], None)
        .await;
    assert_eq!(boites.corps["boites"][1], json!({"id": 2, "adresse": BOB}));
    assert_eq!(
        banc.appel(Method::GET, URL, &[&alice], None).await.corps["address"],
        ALICE
    );
    // La session de Bob, sans gestion, reconnecte sa propre boîte.
    let bob = banc.session(2)?;
    let propre = banc.appel(Method::PUT, url, &[&bob], secret(PASS)).await;
    assert_eq!(propre.statut, StatusCode::NO_CONTENT);
    Ok(())
}
