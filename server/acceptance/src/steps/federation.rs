//! Connexion fédérée avec le Dex du banc. Le navigateur de la recette suit les redirections
//! sans en exécuter aucune : il remplit le formulaire de Dex, puis rapporte au service de
//! l’exemple le code et le `state` que Dex renvoie à l’adresse de retour déclarée.
use std::{
    collections::BTreeMap,
    env,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use reqwest::{
    Client, Url,
    header::{COOKIE, HeaderMap, LOCATION, SET_COOKIE},
    redirect::Policy,
};
use serde_json::{Value, json};

use super::{Example, Problem, StatusCode, TOKEN, World, example_value, expect, parameter};

/// Client et secret déclarés dans `bench/dex/config.yaml`.
const CLIENT: &str = "pli";
const SECRET_CLIENT: &str = "pli-dex-secret-fictif";
/// Adresse de retour déclarée chez Dex.
const RETOUR: &str = "http://127.0.0.1:8080/api/v1/federation/retour";
const TENTATIVE: &str = "__Host-pli_federation";
const ATTENTE: &str = "__Host-pli_rattachement";
const SESSION: &str = "__Host-pli_session";
/// Au plus autant de pages chez Dex avant de revenir au service.
const ETAPES_MAX: usize = 8;

#[derive(Default)]
pub(super) struct FederationSteps {
    /// Cookies du navigateur de la recette pour le service, par nom.
    cookies: BTreeMap<String, String>,
    /// Où le dernier retour a renvoyé le navigateur, et s’il y a posé une session.
    issue: Option<(String, bool)>,
    /// Boîte créée chez GreenMail pour l’exemple.
    ephemere: Option<String>,
    /// Variables de la recette qu’un test fixe ; les autres viennent de l’environnement.
    variables: BTreeMap<String, String>,
}

impl FederationSteps {
    /// Garde les cookies que pose une réponse ; une valeur vide ou échue efface le cookie.
    fn retenir(&mut self, entetes: &HeaderMap) {
        for (nom, valeur) in cookies_poses(entetes) {
            match valeur {
                Some(valeur) => self.cookies.insert(nom, valeur),
                None => self.cookies.remove(&nom),
            };
        }
    }

    fn en_tete(&self, noms: &[&str]) -> Option<String> {
        let paires: Vec<_> = noms
            .iter()
            .filter_map(|nom| self.cookies.get(*nom).map(|v| format!("{nom}={v}")))
            .collect();
        (!paires.is_empty()).then(|| paires.join("; "))
    }

    /// Une variable de la recette : celle qu’un test a fixée, sinon celle de l’environnement.
    fn variable(&self, nom: &str) -> Result<String, Problem> {
        self.variables
            .get(nom)
            .cloned()
            .map_or_else(|| env::var(nom), Ok)
            .map_err(|_| {
                Problem::infra(format!(
                    "{nom} absente : lancez la recette par scripts/acceptation.sh, avec Dex."
                ))
            })
    }
}

/// Les cookies d’une réponse : nom et valeur, `None` pour un cookie effacé.
fn cookies_poses(entetes: &HeaderMap) -> Vec<(String, Option<String>)> {
    entetes
        .get_all(SET_COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .filter_map(|cookie| {
            let (paire, attributs) = cookie.split_once(';').unwrap_or((cookie, ""));
            let (nom, valeur) = paire.trim().split_once('=')?;
            let efface = valeur.is_empty() || attributs.contains("Max-Age=0");
            Some((nom.to_owned(), (!efface).then(|| valeur.to_owned())))
        })
        .collect()
}

/// La cible du formulaire de connexion de Dex, telle que la page l’écrit en HTML.
fn action_du_formulaire(page: &str) -> Option<String> {
    let formulaire = &page[page.find("<form")?..];
    let debut = formulaire.find("action=\"")? + "action=\"".len();
    let fin = formulaire[debut..].find('"')? + debut;
    Some(formulaire[debut..fin].replace("&amp;", "&"))
}

/// Le code et le `state` d’une adresse de retour.
fn code_et_state(retour: &Url) -> Option<(String, String)> {
    let parametre = |nom: &str| {
        retour
            .query_pairs()
            .find(|(cle, _)| cle == nom)
            .map(|(_, v)| v.into_owned())
    };
    Some((parametre("code")?, parametre("state")?))
}

/// L’identité de Dex de chaque personne de la recette, et son mot de passe fictif.
fn compte_dex(nom: &str) -> Result<(String, String), Problem> {
    match nom {
        "Alice" | "Bob" | "Dana" => {
            let nom = nom.to_lowercase();
            Ok((format!("{nom}@recette.test"), format!("{nom}-dex")))
        }
        autre => Err(Problem::Step(format!("Personne inconnue de Dex : {autre}"))),
    }
}

/// Une adresse telle que l’écrivent les exemples : la boîte éphémère, ou sa partie locale.
fn etiquette(adresse: &str, ephemere: Option<&str>) -> String {
    if Some(adresse) == ephemere {
        return "ephemere".into();
    }
    adresse.split('@').next().unwrap_or(adresse).to_owned()
}

fn liste(etiquettes: Vec<String>) -> String {
    if etiquettes.is_empty() {
        "aucune".into()
    } else {
        etiquettes.join(",")
    }
}

impl World {
    fn navigateur(&self) -> Result<Client, Problem> {
        Client::builder()
            .no_proxy()
            .redirect(Policy::none())
            .timeout(Duration::from_secs(10))
            .build()
            .map_err(Problem::infra)
    }

    fn url_service(&self, chemin: &str) -> String {
        format!("http://{}{chemin}", self.address)
    }

    async fn regler_fournisseur(&mut self, politique: &str) -> Result<(), Problem> {
        let creation = match politique {
            "creation" => true,
            "refus" => false,
            autre => return Err(Problem::Step(format!("Politique inconnue : {autre}"))),
        };
        let reglage = json!({
            "emetteur": self.federation.variable("PLI_APS_DEX_ISSUER")?, "client": CLIENT,
            "secret": SECRET_CLIENT, "libelle": "Dex de recette", "retour": RETOUR,
            "creation": creation,
        });
        let url = self.url_service("/api/admin/v1/federation");
        self.send(self.client.put(url).bearer_auth(TOKEN).json(&reglage))
            .await?;
        expect(self.response()?.0, StatusCode::OK)
    }

    /// Part du service vers Dex ; rend l’adresse d’autorisation et le cookie de la tentative.
    async fn commencer(&mut self, rattacher: bool) -> Result<(Url, String), Problem> {
        let chemin = match rattacher {
            true => "/api/v1/federation/debut?rattacher=1",
            false => "/api/v1/federation/debut",
        };
        let mut requete = self.navigateur()?.get(self.url_service(chemin));
        if let (true, Some(session)) = (rattacher, self.session.cookie()) {
            requete = requete.header(COOKIE, session);
        }
        let reponse = requete.send().await.map_err(Problem::infra)?;
        expect(reponse.status(), StatusCode::SEE_OTHER)?;
        let (_, tentative) = cookies_poses(reponse.headers())
            .into_iter()
            .find(|(nom, _)| nom == TENTATIVE)
            .ok_or_else(|| Problem::Step("Le service n’a pas posé de tentative.".into()))?;
        let tentative = tentative.ok_or_else(|| Problem::Step("Tentative vide.".into()))?;
        let lieu = lieu(
            reponse.headers(),
            &Url::parse(&self.url_service("/")).map_err(Problem::infra)?,
        )?;
        Ok((lieu, format!("{TENTATIVE}={tentative}")))
    }

    /// Se connecte chez Dex et rend l’adresse de retour où Dex renvoie le navigateur.
    async fn chez_dex(&self, mut url: Url, nom: &str) -> Result<Url, Problem> {
        let (login, mot) = compte_dex(nom)?;
        let navigateur = self.navigateur()?;
        for _ in 0..ETAPES_MAX {
            if url.as_str().starts_with(RETOUR) {
                return Ok(url);
            }
            let reponse = navigateur
                .get(url.clone())
                .send()
                .await
                .map_err(Problem::infra)?;
            if reponse.status().is_redirection() {
                url = lieu(reponse.headers(), &url)?;
                continue;
            }
            let page = reponse.text().await.map_err(Problem::infra)?;
            let action = action_du_formulaire(&page)
                .ok_or_else(|| Problem::Step("Formulaire de Dex introuvable.".into()))?;
            let cible = url.join(&action).map_err(Problem::infra)?;
            let envoi = navigateur
                .post(cible.clone())
                .form(&[("login", login.as_str()), ("password", mot.as_str())])
                .send()
                .await
                .map_err(Problem::infra)?;
            if !envoi.status().is_redirection() {
                return Err(Problem::Step(format!("Dex refuse la connexion de {nom}.")));
            }
            url = lieu(envoi.headers(), &cible)?;
        }
        Err(Problem::Step("Dex ne renvoie pas vers le service.".into()))
    }

    /// Rapporte au service le retour de Dex, avec ou sans le cookie de la tentative.
    async fn rapporter(&mut self, retour: &Url, tentative: Option<&str>) -> Result<(), Problem> {
        let (code, state) = code_et_state(retour)
            .ok_or_else(|| Problem::Step("Retour de Dex sans code ni state.".into()))?;
        self.revenir(&code, &state, tentative).await
    }

    async fn revenir(
        &mut self,
        code: &str,
        state: &str,
        tentative: Option<&str>,
    ) -> Result<(), Problem> {
        let url = Url::parse_with_params(
            &self.url_service("/api/v1/federation/retour"),
            [("code", code), ("state", state)],
        )
        .map_err(Problem::infra)?;
        let mut requete = self.navigateur()?.get(url);
        if let Some(cookie) = tentative {
            requete = requete.header(COOKIE, cookie);
        }
        let reponse = requete.send().await.map_err(Problem::infra)?;
        expect(reponse.status(), StatusCode::SEE_OTHER)?;
        self.federation.retenir(reponse.headers());
        let cible = reponse
            .headers()
            .get(LOCATION)
            .and_then(|v| v.to_str().ok())
            .ok_or_else(|| Problem::Step("Retour sans redirection.".into()))?
            .to_owned();
        let session = cookies_poses(reponse.headers())
            .into_iter()
            .find_map(|(nom, valeur)| (nom == SESSION).then_some(valeur).flatten());
        self.federation.issue = Some((cible, session.is_some()));
        if let Some(valeur) = session {
            self.session.adopter(format!("{SESSION}={valeur}"));
            self.read_current(self.url_service("/api/v1/session"))
                .await?;
        }
        Ok(())
    }

    async fn se_connecter(&mut self, nom: &str) -> Result<(), Problem> {
        let (autorisation, tentative) = self.commencer(false).await?;
        let retour = self.chez_dex(autorisation, nom).await?;
        self.rapporter(&retour, Some(&tentative)).await
    }

    /// Alice ouvre sa session par son secret, rattache les boîtes voulues, puis lie son
    /// identité de Dex depuis ses réglages.
    async fn lier(&mut self, boites: &[(String, String)]) -> Result<(), Problem> {
        self.open_mailbox("alice", "alice-test").await?;
        expect(self.response()?.0, StatusCode::OK)?;
        let session = self
            .session
            .cookie()
            .ok_or_else(|| Problem::Step("Session absente.".into()))?;
        for (adresse, secret) in boites {
            let url = self.url_service("/api/v1/accounts");
            let corps = json!({"address": adresse, "password": secret});
            self.send(self.client.post(url).header(COOKIE, &session).json(&corps))
                .await?;
            expect(self.response()?.0, StatusCode::OK)?;
        }
        let (autorisation, tentative) = self.commencer(true).await?;
        let retour = self.chez_dex(autorisation, "Alice").await?;
        self.rapporter(&retour, Some(&tentative)).await?;
        let issue = self.federation.issue.clone().map(|(cible, _)| cible);
        expect(
            issue.as_deref().unwrap_or("aucun retour"),
            "/reglages?federation=rattachee",
        )
    }

    async fn greenmail(
        &self,
        methode: reqwest::Method,
        chemin: &str,
        corps: Option<Value>,
    ) -> Result<(), Problem> {
        let url = format!(
            "{}{chemin}",
            self.federation.variable("PLI_APS_GREENMAIL_API")?
        );
        let mut requete = self.client.request(methode, url);
        if let Some(corps) = corps {
            requete = requete.json(&corps);
        }
        let reponse = requete.send().await.map_err(Problem::infra)?;
        if reponse.status().is_success() {
            Ok(())
        } else {
            Err(Problem::infra(format!(
                "GreenMail refuse {chemin} : {}",
                reponse.status()
            )))
        }
    }

    /// Une boîte neuve chez GreenMail, propre à l’exemple : la recette peut changer son secret.
    async fn creer_ephemere(&mut self) -> Result<(String, String), Problem> {
        let instant = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(Problem::infra)?
            .as_nanos();
        let adresse = format!("ephemere{instant}@recette.test");
        let secret = "avant-fictif".to_owned();
        let compte = json!({"email": adresse, "login": adresse, "password": secret});
        self.greenmail(reqwest::Method::POST, "/api/user", Some(compte))
            .await?;
        self.federation.ephemere = Some(adresse.clone());
        Ok((adresse, secret))
    }

    async fn changer_secret_ephemere(&mut self) -> Result<(), Problem> {
        let adresse = self
            .federation
            .ephemere
            .clone()
            .ok_or_else(|| Problem::Step("Boîte éphémère absente.".into()))?;
        self.greenmail(
            reqwest::Method::DELETE,
            &format!("/api/user/{adresse}"),
            None,
        )
        .await?;
        let compte = json!({"email": adresse, "login": adresse, "password": "apres-fictif"});
        self.greenmail(reqwest::Method::POST, "/api/user", Some(compte))
            .await
    }

    /// Un retour d’Alice que le service doit refuser.
    async fn falsifier(&mut self, falsification: &str) -> Result<(), Problem> {
        let (autorisation, tentative) = self.commencer(false).await?;
        let retour = self.chez_dex(autorisation, "Alice").await?;
        let (code, state) = code_et_state(&retour)
            .ok_or_else(|| Problem::Step("Retour de Dex sans code ni state.".into()))?;
        match falsification {
            "un state étranger" => {
                // Le cookie d’une autre tentative, du même navigateur.
                let (_, autre) = self.commencer(false).await?;
                self.revenir(&code, &state, Some(&autre)).await
            }
            "le code d’une autre autorisation" => {
                let (autorisation, _) = self.commencer(false).await?;
                let autre = self.chez_dex(autorisation, "Alice").await?;
                let (code_autre, _) = code_et_state(&autre)
                    .ok_or_else(|| Problem::Step("Retour de Dex sans code.".into()))?;
                self.revenir(&code_autre, &state, Some(&tentative)).await
            }
            "un code déjà échangé" => {
                self.revenir(&code, &state, Some(&tentative)).await?;
                self.revenir(&code, &state, Some(&tentative)).await
            }
            "aucun cookie de tentative" => self.revenir(&code, &state, None).await,
            autre => Err(Problem::Step(format!("Falsification inconnue : {autre}"))),
        }
    }

    async fn prouver(&mut self, nom: &str, secret: &str) -> Result<(), Problem> {
        let mut requete = self
            .client
            .post(self.url_service("/api/v1/session"))
            .json(&json!({"address": format!("{nom}@recette.test"), "password": secret}));
        if let Some(cookies) = self.federation.en_tete(&[ATTENTE]) {
            requete = requete.header(COOKIE, cookies);
        }
        self.send(requete).await
    }

    fn adresses(&self, valeur: &Value, champ: &str) -> Result<String, Problem> {
        let ephemere = self.federation.ephemere.as_deref();
        let adresses = valeur
            .as_array()
            .ok_or_else(|| Problem::Step("Liste de boîtes absente.".into()))?
            .iter()
            .map(|boite| {
                boite[champ]
                    .as_str()
                    .map(|a| etiquette(a, ephemere))
                    .ok_or_else(|| Problem::Step("Adresse de boîte absente.".into()))
            })
            .collect::<Result<Vec<_>, _>>()?;
        Ok(liste(adresses))
    }

    pub(super) async fn federation_step(
        &mut self,
        text: &str,
        row: &Example,
    ) -> Result<bool, Problem> {
        if let Some(cle) = parameter(text, "le fournisseur fédéré est réglé avec la politique ")
        {
            let politique = example_value(row, cle)?.to_owned();
            self.regler_fournisseur(&politique).await?;
            return Ok(true);
        }
        if let Some(cle) = parameter(text, "Alice revient du fournisseur fédéré avec ") {
            let falsification = example_value(row, cle)?.to_owned();
            self.falsifier(&falsification).await?;
            return Ok(true);
        }
        match text {
            "Alice a lié son identité fédérée à son profil" => self.lier(&[]).await?,
            "Alice a lié son identité fédérée à son profil, qui gère aussi la boîte de Bob" => {
                self.lier(&[("bob@recette.test".into(), "bob-test".into())])
                    .await?
            }
            "Alice a lié son identité fédérée à son profil, qui gère aussi une boîte éphémère" =>
            {
                let ephemere = self.creer_ephemere().await?;
                self.lier(&[ephemere]).await?
            }
            "la messagerie change le secret de la boîte éphémère" => {
                self.changer_secret_ephemere().await?
            }
            "Alice se connecte par le fournisseur fédéré" => self.se_connecter("Alice").await?,
            "Dana se connecte par le fournisseur fédéré"
            | "Dana se connecte de nouveau par le fournisseur fédéré" => {
                self.se_connecter("Dana").await?
            }
            "Dana prouve ensuite la boîte de Carol" => self.prouver("carol", "carol-test").await?,
            "je consulte l’annonce de la connexion fédérée" => {
                let url = self.url_service("/api/v1/federation");
                self.send(self.client.get(url)).await?
            }
            _ => return self.federation_assertion(text, row).await,
        }
        Ok(true)
    }

    async fn federation_assertion(&mut self, text: &str, row: &Example) -> Result<bool, Problem> {
        let (prefixe, _) = text.split_once('<').unwrap_or((text, ""));
        let valeur = match prefixe {
            "la connexion fédérée aboutit sur " => self
                .federation
                .issue
                .clone()
                .map(|(cible, _)| cible)
                .ok_or_else(|| Problem::Step("Aucun retour du fournisseur.".into()))?,
            "le fournisseur annoncé est " => self.json()?["fournisseur"]["libelle"]
                .as_str()
                .unwrap_or("aucun")
                .to_owned(),
            "les boîtes à reconnecter sont " => {
                self.read_current(self.url_service("/api/v1/session"))
                    .await?;
                let session = self.json()?;
                match session.get("a_reconnecter") {
                    Some(boites) => self.adresses(boites, "adresse")?,
                    None => liste(Vec::new()),
                }
            }
            "les boîtes de la session sont " => {
                self.read_current(self.url_service("/api/v1/accounts"))
                    .await?;
                let boites = self.json()?["boites"].clone();
                self.adresses(&boites, "adresse")?
            }
            _ => {
                if text == "aucune session n’est ouverte par ce retour" {
                    let ouverte = self.federation.issue.as_ref().is_some_and(|(_, s)| *s);
                    expect(ouverte, false)?;
                    return Ok(true);
                }
                return Ok(false);
            }
        };
        let cle = parameter(text, prefixe)
            .ok_or_else(|| Problem::Step("Paramètre de connexion fédérée absent.".into()))?;
        expect(valeur.as_str(), example_value(row, cle)?)?;
        Ok(true)
    }
}

/// La cible d’une redirection, résolue depuis l’adresse qui l’a rendue.
fn lieu(entetes: &HeaderMap, depuis: &Url) -> Result<Url, Problem> {
    let lieu = entetes
        .get(LOCATION)
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| Problem::Step("Redirection sans adresse.".into()))?;
    depuis.join(lieu).map_err(Problem::infra)
}

#[cfg(test)]
mod tests {
    use std::{
        collections::BTreeSet,
        sync::{Arc, Mutex},
    };

    use axum::{
        Form, Json, Router,
        extract::{Path, Query, State},
        http::Uri,
        response::{Html, IntoResponse, Response},
        routing::{delete, get, post, put},
    };
    use reqwest::header::{AUTHORIZATION, HeaderValue};
    use tokio::net::TcpListener;

    use super::*;

    fn entetes(cookies: &[&str]) -> HeaderMap {
        let mut entetes = HeaderMap::new();
        for cookie in cookies {
            entetes.append(SET_COOKIE, HeaderValue::from_str(cookie).unwrap());
        }
        entetes
    }

    #[test]
    fn retient_les_cookies_poses_et_oublie_ceux_qu_on_efface() {
        let mut etapes = FederationSteps::default();
        etapes.retenir(&entetes(&[
            "__Host-pli_federation=abc; Path=/; SameSite=Lax; Max-Age=600",
            "__Host-pli_rattachement=def; Path=/",
            "sans-valeur",
        ]));
        assert_eq!(
            etapes.en_tete(&[TENTATIVE, ATTENTE, SESSION]).as_deref(),
            Some("__Host-pli_federation=abc; __Host-pli_rattachement=def")
        );
        etapes.retenir(&entetes(&[
            "__Host-pli_federation=; Path=/; Max-Age=0",
            "__Host-pli_rattachement=def; Path=/; Max-Age=0",
        ]));
        assert_eq!(etapes.en_tete(&[TENTATIVE, ATTENTE]), None);
    }

    #[test]
    fn lit_le_formulaire_de_dex_et_son_retour() {
        let page = r#"<html><a href="/x">x</a><form method="post" action="/dex/auth/local/login?back=&amp;state=abc"><input name="login"></form>"#;
        assert_eq!(
            action_du_formulaire(page).as_deref(),
            Some("/dex/auth/local/login?back=&state=abc")
        );
        assert_eq!(action_du_formulaire("<form method=post>"), None);
        assert_eq!(action_du_formulaire(r#"<form action="ouvert"#), None);
        assert_eq!(action_du_formulaire("pas de formulaire"), None);
        let retour = Url::parse(&format!("{RETOUR}?state=s%201&code=c")).unwrap();
        assert_eq!(code_et_state(&retour), Some(("c".into(), "s 1".into())));
        assert_eq!(code_et_state(&Url::parse(RETOUR).unwrap()), None);
        let sans_state = Url::parse(&format!("{RETOUR}?code=c")).unwrap();
        assert_eq!(code_et_state(&sans_state), None);
    }

    #[test]
    fn nomme_les_comptes_et_les_boites_de_la_recette() {
        assert_eq!(
            compte_dex("Dana").ok(),
            Some(("dana@recette.test".into(), "dana-dex".into()))
        );
        assert_eq!(
            compte_dex("Alice").ok(),
            Some(("alice@recette.test".into(), "alice-dex".into()))
        );
        assert_eq!(
            compte_dex("Bob").ok(),
            Some(("bob@recette.test".into(), "bob-dex".into()))
        );
        assert!(compte_dex("Carol").is_err());
        let ephemere = Some("ephemere1@recette.test");
        assert_eq!(etiquette("ephemere1@recette.test", ephemere), "ephemere");
        assert_eq!(etiquette("bob@recette.test", ephemere), "bob");
        assert_eq!(etiquette("sans-domaine", None), "sans-domaine");
        assert_eq!(liste(Vec::new()), "aucune");
        assert_eq!(liste(vec!["alice".into(), "bob".into()]), "alice,bob");
    }

    #[test]
    fn resout_une_redirection_relative() {
        let depuis = Url::parse("http://127.0.0.1:5556/dex/auth?x=1").unwrap();
        let mut avec = HeaderMap::new();
        avec.insert(LOCATION, HeaderValue::from_static("/dex/auth/local?y=2"));
        assert_eq!(
            lieu(&avec, &depuis).unwrap().as_str(),
            "http://127.0.0.1:5556/dex/auth/local?y=2"
        );
        assert!(lieu(&HeaderMap::new(), &depuis).is_err());
    }

    /// Le service, Dex et GreenMail d’un exemple, simulés sur un seul port.
    #[derive(Default)]
    struct Banc {
        /// Chaque requête reçue : ce qu’elle demande, les cookies présentés et son corps.
        journal: Vec<[String; 3]>,
        /// La politique réglée : créer, ou non, le profil d’une identité inconnue.
        creation: Option<bool>,
        /// Les tentatives, par `state` : leur cookie, et si elles rattachent une identité.
        tentatives: BTreeMap<String, (String, bool)>,
        /// Les codes de Dex : le `state` et la personne de leur autorisation.
        codes: BTreeMap<String, (String, String)>,
        echanges: BTreeSet<String>,
        /// Les personnes dont l’identité est liée à un profil.
        liees: BTreeSet<String>,
        /// Dex se renvoie sans fin à lui-même, ou rend une page sans formulaire.
        dex_en_boucle: bool,
        dex_sans_formulaire: bool,
        /// Les boîtes rattachées au profil d’Alice, et celles dont la messagerie a changé le secret.
        boites: Vec<String>,
        a_reconnecter: Option<Vec<String>>,
    }

    type Partage = Arc<Mutex<Banc>>;

    fn noter(banc: &Partage, demande: String, entetes: &HeaderMap, corps: String) {
        let cookies = entetes
            .get(COOKIE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("-")
            .to_owned();
        banc.lock().unwrap().journal.push([demande, cookies, corps]);
    }

    /// La valeur d’un cookie présenté.
    fn presente<'a>(entetes: &'a HeaderMap, nom: &str) -> Option<&'a str> {
        entetes
            .get(COOKIE)?
            .to_str()
            .ok()?
            .split("; ")
            .find_map(|paire| paire.strip_prefix(nom)?.strip_prefix('='))
    }

    fn rediriger(vers: &str, cookies: &[String]) -> Response {
        let mut reponse = (StatusCode::SEE_OTHER, [(LOCATION, vers.to_owned())]).into_response();
        for cookie in cookies {
            reponse
                .headers_mut()
                .append(SET_COOKIE, HeaderValue::from_str(cookie).unwrap());
        }
        reponse
    }

    async fn regler(
        State(banc): State<Partage>,
        entetes: HeaderMap,
        Json(corps): Json<Value>,
    ) -> StatusCode {
        let jeton = entetes
            .get(AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("-");
        noter(
            &banc,
            format!("PUT réglage {jeton}"),
            &entetes,
            corps.to_string(),
        );
        banc.lock().unwrap().creation = corps["creation"].as_bool();
        StatusCode::OK
    }

    async fn annonce(State(banc): State<Partage>) -> Json<Value> {
        let reglee = banc.lock().unwrap().creation.is_some();
        Json(json!({"fournisseur": reglee.then(|| json!({"libelle": "Dex de recette"}))}))
    }

    async fn debut(
        State(banc): State<Partage>,
        Query(requete): Query<BTreeMap<String, String>>,
        entetes: HeaderMap,
    ) -> Response {
        let rattacher = requete.get("rattacher").is_some_and(|v| v == "1");
        noter(
            &banc,
            format!("GET début rattacher={rattacher}"),
            &entetes,
            String::new(),
        );
        let mut banc = banc.lock().unwrap();
        let rang = banc.tentatives.len() + 1;
        banc.tentatives
            .insert(format!("s{rang}"), (format!("t{rang}"), rattacher));
        rediriger(
            &format!("/dex/auth?state=s{rang}"),
            &[format!("{TENTATIVE}=t{rang}; Path=/; Max-Age=600")],
        )
    }

    async fn autoriser(State(banc): State<Partage>, uri: Uri) -> Response {
        noter(
            &banc,
            format!("GET {}", uri.path()),
            &HeaderMap::new(),
            String::new(),
        );
        let suite = if banc.lock().unwrap().dex_en_boucle {
            uri.to_string()
        } else {
            format!("/dex/auth/local?{}", uri.query().unwrap_or_default())
        };
        rediriger(&suite, &[])
    }

    async fn page_de_connexion(
        State(banc): State<Partage>,
        Query(requete): Query<BTreeMap<String, String>>,
    ) -> Html<String> {
        if banc.lock().unwrap().dex_sans_formulaire {
            return Html("<p>Dex est indisponible.</p>".into());
        }
        let state = &requete["state"];
        Html(format!(
            r#"<form method="post" action="/dex/auth/local/login?back=&amp;state={state}"><input name="login"></form>"#
        ))
    }

    async fn se_connecter_chez_dex(
        State(banc): State<Partage>,
        Query(requete): Query<BTreeMap<String, String>>,
        Form(formulaire): Form<BTreeMap<String, String>>,
    ) -> Response {
        let qui = formulaire["login"]
            .trim_end_matches("@recette.test")
            .to_owned();
        let connue = ["alice", "dana"].contains(&qui.as_str())
            && formulaire["password"] == format!("{qui}-dex");
        if !connue {
            return Html("Identifiants refusés.").into_response();
        }
        let state = requete["state"].clone();
        let mut banc = banc.lock().unwrap();
        let code = format!("c{}", banc.codes.len() + 1);
        banc.codes.insert(code.clone(), (state.clone(), qui));
        rediriger(&format!("{RETOUR}?code={code}&state={state}"), &[])
    }

    async fn retour(
        State(banc): State<Partage>,
        Query(requete): Query<BTreeMap<String, String>>,
        entetes: HeaderMap,
    ) -> Response {
        let (code, state) = (&requete["code"], &requete["state"]);
        noter(
            &banc,
            format!("GET retour {code} {state}"),
            &entetes,
            String::new(),
        );
        let mut banc = banc.lock().unwrap();
        let efface = format!("{TENTATIVE}=; Path=/; Max-Age=0");
        let valable = match (banc.tentatives.get(state), banc.codes.get(code)) {
            (Some((cookie, rattacher)), Some((origine, qui)))
                if presente(&entetes, TENTATIVE) == Some(cookie.as_str()) && origine == state =>
            {
                Some((*rattacher, qui.clone()))
            }
            _ => None,
        };
        // Un code ne s’échange qu’une fois.
        let Some((rattacher, qui)) = valable.filter(|_| banc.echanges.insert(code.clone())) else {
            return rediriger("/?federation=refusee", &[efface]);
        };
        if rattacher {
            banc.liees.insert(qui);
            return rediriger("/reglages?federation=rattachee", &[efface]);
        }
        if banc.liees.contains(&qui) {
            return rediriger("/", &[efface, format!("{SESSION}=f-{qui}; Path=/")]);
        }
        if banc.creation == Some(true) {
            let attente = format!("{ATTENTE}=a-{qui}; Path=/");
            return rediriger("/?federation=a_rattacher", &[efface, attente]);
        }
        rediriger("/?federation=inconnue", &[efface])
    }

    async fn session(State(banc): State<Partage>, entetes: HeaderMap) -> Json<Value> {
        noter(&banc, "GET session".into(), &entetes, String::new());
        let mut session = json!({"adresse": "alice@recette.test"});
        if let Some(boites) = &banc.lock().unwrap().a_reconnecter {
            let boites: Vec<Value> = boites.iter().map(|a| json!({"adresse": a})).collect();
            session["a_reconnecter"] = Value::Array(boites);
        }
        Json(session)
    }

    /// Une boîte prouvée par son secret ; avec le cookie d’attente, elle lie l’identité fédérée.
    async fn ouvrir(
        State(banc): State<Partage>,
        entetes: HeaderMap,
        Json(corps): Json<Value>,
    ) -> Response {
        noter(&banc, "POST session".into(), &entetes, corps.to_string());
        let adresse = corps["address"].as_str().unwrap_or_default();
        let qui = adresse.trim_end_matches("@recette.test");
        if corps["password"] != format!("{qui}-test") {
            return StatusCode::UNAUTHORIZED.into_response();
        }
        if let Some(attente) = presente(&entetes, ATTENTE) {
            let liee = attente.trim_start_matches("a-").to_owned();
            banc.lock().unwrap().liees.insert(liee);
        }
        let cookie = format!("{SESSION}=s-{qui}; Path=/");
        ([(SET_COOKIE, cookie)], Json(json!({"adresse": adresse}))).into_response()
    }

    async fn rattacher_boite(
        State(banc): State<Partage>,
        entetes: HeaderMap,
        Json(corps): Json<Value>,
    ) -> Json<Value> {
        noter(&banc, "POST boîtes".into(), &entetes, corps.to_string());
        let adresse = corps["address"].as_str().unwrap_or_default().to_owned();
        banc.lock().unwrap().boites.push(adresse);
        Json(json!({}))
    }

    async fn lister_boites(State(banc): State<Partage>, entetes: HeaderMap) -> Json<Value> {
        noter(&banc, "GET boîtes".into(), &entetes, String::new());
        let autres = banc.lock().unwrap().boites.clone();
        let boites: Vec<Value> = std::iter::once("alice@recette.test".to_owned())
            .chain(autres)
            .map(|a| json!({"adresse": a}))
            .collect();
        Json(json!({"boites": boites}))
    }

    async fn creer_chez_greenmail(
        State(banc): State<Partage>,
        Json(corps): Json<Value>,
    ) -> StatusCode {
        noter(
            &banc,
            "POST GreenMail".into(),
            &HeaderMap::new(),
            corps.to_string(),
        );
        StatusCode::OK
    }

    async fn effacer_chez_greenmail(
        State(banc): State<Partage>,
        Path(adresse): Path<String>,
    ) -> StatusCode {
        noter(
            &banc,
            format!("DELETE GreenMail {adresse}"),
            &HeaderMap::new(),
            String::new(),
        );
        banc.lock()
            .unwrap()
            .a_reconnecter
            .get_or_insert_default()
            .push(adresse);
        StatusCode::OK
    }

    /// Mène `recette` avec un monde neuf, face au faux service, à son Dex et à son GreenMail.
    async fn face_au_banc(banc: &Partage, recette: impl AsyncFnOnce(&mut World)) {
        let ecoute = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let adresse = ecoute.local_addr().unwrap();
        let mut world = World::new(adresse).unwrap();
        world.federation.variables.extend([
            (
                "PLI_APS_DEX_ISSUER".to_owned(),
                format!("http://{adresse}/dex"),
            ),
            (
                "PLI_APS_GREENMAIL_API".to_owned(),
                format!("http://{adresse}"),
            ),
        ]);
        let service = Router::new()
            .route("/api/admin/v1/federation", put(regler))
            .route("/api/v1/federation", get(annonce))
            .route("/api/v1/federation/debut", get(debut))
            .route("/api/v1/federation/retour", get(retour))
            .route("/api/v1/session", get(session).post(ouvrir))
            .route("/api/v1/accounts", get(lister_boites).post(rattacher_boite))
            .route("/dex/auth", get(autoriser))
            .route("/dex/auth/local", get(page_de_connexion))
            .route("/dex/auth/local/login", post(se_connecter_chez_dex))
            .route("/api/user", post(creer_chez_greenmail))
            .route("/api/user/{adresse}", delete(effacer_chez_greenmail))
            .with_state(banc.clone());
        tokio::select! {
            _ = axum::serve(ecoute, service) => panic!("Arrêt du faux service"),
            () = recette(&mut world) => {}
        }
    }

    fn journal(banc: &Partage) -> Vec<[String; 3]> {
        banc.lock().unwrap().journal.clone()
    }

    fn demande(demande: &str, cookies: &str, corps: &str) -> [String; 3] {
        [demande.into(), cookies.into(), corps.into()]
    }

    fn exemple(valeurs: &[(&str, &str)]) -> Example {
        valeurs
            .iter()
            .map(|(cle, valeur)| ((*cle).to_owned(), (*valeur).to_owned()))
            .collect()
    }

    #[tokio::test]
    async fn regle_le_fournisseur_selon_la_politique_puis_l_annonce() {
        let banc = Partage::default();
        let consulter = "je consulte l’annonce de la connexion fédérée";
        let annonce = "le fournisseur annoncé est <libelle>";
        let regler = "le fournisseur fédéré est réglé avec la politique <politique>";
        face_au_banc(&banc, async |world: &mut World| {
            world.step(consulter, &Example::new()).await.unwrap();
            world
                .step(annonce, &exemple(&[("libelle", "aucun")]))
                .await
                .unwrap();
            for (politique, creation) in [("creation", true), ("refus", false)] {
                let politique = exemple(&[("politique", politique)]);
                world.step(regler, &politique).await.unwrap();
                let [demande, _, corps] = journal(&banc).pop().unwrap();
                assert_eq!(demande, format!("PUT réglage Bearer {TOKEN}"));
                let attendu = json!({
                    "emetteur": format!("http://{}/dex", world.address), "client": "pli",
                    "secret": "pli-dex-secret-fictif", "libelle": "Dex de recette",
                    "retour": RETOUR, "creation": creation,
                });
                assert_eq!(serde_json::from_str::<Value>(&corps).unwrap(), attendu);
            }
            let inconnue = exemple(&[("politique", "parfois")]);
            let refus = world.step(regler, &inconnue).await.unwrap_err();
            assert!(format!("{refus:?}").contains("Politique inconnue : parfois"));
            world.step(consulter, &Example::new()).await.unwrap();
            let libelle = exemple(&[("libelle", "Dex de recette")]);
            world.step(annonce, &libelle).await.unwrap();
            let autre = exemple(&[("libelle", "aucun")]);
            assert!(world.step(annonce, &autre).await.is_err());
        })
        .await;
    }

    #[tokio::test]
    async fn une_identite_liee_ouvre_sa_session_et_retrouve_ses_boites() {
        let banc = Partage::default();
        face_au_banc(&banc, async |world: &mut World| {
            let vide = Example::new();
            let lier =
                "Alice a lié son identité fédérée à son profil, qui gère aussi la boîte de Bob";
            world.step(lier, &vide).await.unwrap();
            world
                .step("Alice se connecte par le fournisseur fédéré", &vide)
                .await
                .unwrap();
            assert_eq!(
                world.session.cookie().as_deref(),
                Some("__Host-pli_session=f-alice")
            );
            for (texte, valeur) in [
                ("la connexion fédérée aboutit sur <valeur>", "/"),
                ("les boîtes de la session sont <valeur>", "alice,bob"),
                ("les boîtes à reconnecter sont <valeur>", "aucune"),
            ] {
                world
                    .step(texte, &exemple(&[("valeur", valeur)]))
                    .await
                    .unwrap();
            }
            // Ce retour a ouvert une session.
            let ouverte = "aucune session n’est ouverte par ce retour";
            assert!(world.step(ouverte, &vide).await.is_err());
            // Une étape d’un autre domaine passe aux suivantes.
            let ailleurs = world.federation_step("je consulte ma session", &vide);
            assert!(!ailleurs.await.unwrap());
        })
        .await;
        let journal = journal(&banc);
        let alice = r#"{"address":"alice@recette.test","password":"alice-test"}"#;
        let bob = r#"{"address":"bob@recette.test","password":"bob-test"}"#;
        for attendue in [
            demande("POST session", "-", alice),
            demande("POST boîtes", "__Host-pli_session=s-alice", bob),
            // Le rattachement passe avec la session ; la connexion, sans elle.
            demande("GET début rattacher=true", "__Host-pli_session=s-alice", ""),
            demande("GET retour c1 s1", "__Host-pli_federation=t1", ""),
            demande("GET début rattacher=false", "-", ""),
            demande("GET retour c2 s2", "__Host-pli_federation=t2", ""),
            demande("GET session", "__Host-pli_session=f-alice", ""),
        ] {
            assert!(
                journal.contains(&attendue),
                "{attendue:?} absente de {journal:?}"
            );
        }
    }

    #[tokio::test]
    async fn signale_la_boite_dont_la_messagerie_a_change_le_secret() {
        let banc = Partage::default();
        let mut ephemere = String::new();
        face_au_banc(&banc, async |world: &mut World| {
            let vide = Example::new();
            for etape in [
                "Alice a lié son identité fédérée à son profil, qui gère aussi une boîte éphémère",
                "la messagerie change le secret de la boîte éphémère",
                "Alice se connecte par le fournisseur fédéré",
            ] {
                world.step(etape, &vide).await.unwrap();
            }
            for (texte, valeur) in [
                ("les boîtes à reconnecter sont <valeur>", "ephemere"),
                ("les boîtes de la session sont <valeur>", "alice,ephemere"),
            ] {
                world
                    .step(texte, &exemple(&[("valeur", valeur)]))
                    .await
                    .unwrap();
            }
            ephemere = world.federation.ephemere.clone().unwrap();
        })
        .await;
        assert!(ephemere.starts_with("ephemere"), "{ephemere}");
        assert!(ephemere.ends_with("@recette.test"), "{ephemere}");
        let compte = |secret: &str| {
            json!({"email": ephemere, "login": ephemere, "password": secret}).to_string()
        };
        let journal = journal(&banc);
        for attendue in [
            demande("POST GreenMail", "-", &compte("avant-fictif")),
            demande(&format!("DELETE GreenMail {ephemere}"), "-", ""),
            demande("POST GreenMail", "-", &compte("apres-fictif")),
        ] {
            assert!(
                journal.contains(&attendue),
                "{attendue:?} absente de {journal:?}"
            );
        }
    }

    #[tokio::test]
    async fn une_identite_inconnue_est_creee_ou_refusee_selon_la_politique() {
        for (politique, issue, retour, attente) in [
            (
                "creation",
                "/?federation=a_rattacher",
                "/",
                "__Host-pli_rattachement=a-dana",
            ),
            (
                "refus",
                "/?federation=inconnue",
                "/?federation=inconnue",
                "-",
            ),
        ] {
            let banc = Partage::default();
            face_au_banc(&banc, async |world: &mut World| {
                let vide = Example::new();
                let regler = "le fournisseur fédéré est réglé avec la politique <politique>";
                world
                    .step(regler, &exemple(&[("politique", politique)]))
                    .await
                    .unwrap();
                let aboutit = "la connexion fédérée aboutit sur <issue>";
                world
                    .step("Dana se connecte par le fournisseur fédéré", &vide)
                    .await
                    .unwrap();
                world
                    .step(aboutit, &exemple(&[("issue", issue)]))
                    .await
                    .unwrap();
                let ouverte = "aucune session n’est ouverte par ce retour";
                world.step(ouverte, &vide).await.unwrap();
                world
                    .step("Dana prouve ensuite la boîte de Carol", &vide)
                    .await
                    .unwrap();
                let code = exemple(&[("code", "200")]);
                world
                    .step("le service répond avec le code <code>", &code)
                    .await
                    .unwrap();
                let encore = "Dana se connecte de nouveau par le fournisseur fédéré";
                world.step(encore, &vide).await.unwrap();
                world
                    .step(aboutit, &exemple(&[("issue", retour)]))
                    .await
                    .unwrap();
            })
            .await;
            let carol = r#"{"address":"carol@recette.test","password":"carol-test"}"#;
            assert!(
                journal(&banc).contains(&demande("POST session", attente, carol)),
                "{politique}"
            );
        }
    }

    #[tokio::test]
    async fn refuse_chaque_retour_falsifie() {
        for (falsification, dernier) in [
            (
                "un state étranger",
                demande("GET retour c2 s2", "__Host-pli_federation=t3", ""),
            ),
            (
                "le code d’une autre autorisation",
                demande("GET retour c3 s2", "__Host-pli_federation=t2", ""),
            ),
            (
                "un code déjà échangé",
                demande("GET retour c2 s2", "__Host-pli_federation=t2", ""),
            ),
            (
                "aucun cookie de tentative",
                demande("GET retour c2 s2", "-", ""),
            ),
        ] {
            let banc = Partage::default();
            face_au_banc(&banc, async |world: &mut World| {
                let vide = Example::new();
                let lier = "Alice a lié son identité fédérée à son profil";
                world.step(lier, &vide).await.unwrap();
                let revenir = "Alice revient du fournisseur fédéré avec <falsification>";
                let falsifie = exemple(&[("falsification", falsification)]);
                world.step(revenir, &falsifie).await.unwrap();
                let refusee = exemple(&[("issue", "/?federation=refusee")]);
                let aboutit = "la connexion fédérée aboutit sur <issue>";
                world.step(aboutit, &refusee).await.unwrap();
                let ouverte = "aucune session n’est ouverte par ce retour";
                world.step(ouverte, &vide).await.unwrap();
            })
            .await;
            let retours: Vec<_> = journal(&banc)
                .into_iter()
                .filter(|requete| requete[0].starts_with("GET retour"))
                .collect();
            assert_eq!(retours.last(), Some(&dernier), "{falsification}");
            // Seul le rattachement d’Alice part avec sa session : chaque retour falsifié vient
            // d’une connexion.
            let rattachements = journal(&banc)
                .into_iter()
                .filter(|requete| requete[0] == "GET début rattacher=true")
                .count();
            assert_eq!(rattachements, 1, "{falsification}");
        }
        let banc = Partage::default();
        face_au_banc(&banc, async |world: &mut World| {
            let revenir = "Alice revient du fournisseur fédéré avec <falsification>";
            let inconnue = exemple(&[("falsification", "un cookie d’un autre site")]);
            let refus = world.step(revenir, &inconnue).await.unwrap_err();
            assert!(format!("{refus:?}").contains("Falsification inconnue"));
        })
        .await;
    }

    #[tokio::test]
    async fn arrete_la_recette_quand_dex_refuse_tourne_en_rond_ou_perd_son_formulaire() {
        let banc = Partage::default();
        face_au_banc(&banc, async |world: &mut World| {
            let (autorisation, _) = world.commencer(false).await.unwrap();
            let refus = world
                .chez_dex(autorisation.clone(), "Bob")
                .await
                .unwrap_err();
            assert!(format!("{refus:?}").contains("Dex refuse la connexion de Bob."));
            banc.lock().unwrap().dex_sans_formulaire = true;
            let refus = world
                .chez_dex(autorisation.clone(), "Alice")
                .await
                .unwrap_err();
            assert!(format!("{refus:?}").contains("Formulaire de Dex introuvable."));
            banc.lock().unwrap().dex_en_boucle = true;
            let avant = journal(&banc).len();
            let refus = world.chez_dex(autorisation, "Alice").await.unwrap_err();
            assert!(format!("{refus:?}").contains("Dex ne renvoie pas vers le service."));
            // Huit pages au plus chez Dex, puis la recette s’arrête.
            assert_eq!(journal(&banc).len() - avant, 8);
        })
        .await;
    }

    #[test]
    fn une_variable_fixee_passe_avant_l_environnement() {
        let mut etapes = FederationSteps::default();
        let absente = etapes.variable("PLI_APS_VARIABLE_ABSENTE_DES_TESTS");
        assert!(format!("{absente:?}").contains("PLI_APS_VARIABLE_ABSENTE_DES_TESTS absente"));
        etapes
            .variables
            .insert("PLI_APS_DEX_ISSUER".into(), "http://dex.test".into());
        assert_eq!(
            etapes.variable("PLI_APS_DEX_ISSUER").unwrap(),
            "http://dex.test"
        );
    }
}
