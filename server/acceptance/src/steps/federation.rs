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
    use super::*;
    use reqwest::header::HeaderValue;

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
}
