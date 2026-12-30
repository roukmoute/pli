use super::{Example, Problem, World, example_value, expect, parameter, profiles::bench_port};
use reqwest::StatusCode;
use serde_json::{Value, json};

impl World {
    async fn configurer_adresse(
        &mut self,
        nom: &str,
        invitation: Option<String>,
    ) -> Result<(), Problem> {
        let base = format!("http://{}", self.address);
        let login = nom.to_lowercase();
        let data = json!({
            "nom":nom,"adresse":format!("{login}@recette.test"),"secret":format!("{login}-test"),
            "imap":{"host":"127.0.0.1","port":bench_port("PLI_APS_IMAPS_PORT",3993)?,"tls":"implicit"},
            "smtp":{"host":"127.0.0.1","port":bench_port("PLI_APS_SMTPS_PORT",3465)?,"tls":"implicit"},
            "invitation":invitation
        });
        self.send(
            self.client
                .post(format!("{base}/api/v1/installation"))
                .header("origin", base)
                .json(&data),
        )
        .await
    }

    async fn inviter_personne(&mut self, adresse: &str) -> Result<(), Problem> {
        let url = format!("http://{}/api/v1/invitations", self.address);
        self.send(
            self.client
                .post(url)
                .header("cookie", self.session.cookie().unwrap_or_default())
                .json(&json!({"adresse":adresse})),
        )
        .await
    }

    fn valider_ouverture(&self) -> Result<(), Problem> {
        expect(self.response()?.0, StatusCode::OK)
    }

    async fn premier_acces(&mut self) -> Result<(), Problem> {
        self.configurer_adresse("Alice", None).await?;
        self.valider_ouverture()
    }

    async fn ouvrir_invitation(&mut self) -> Result<(), Problem> {
        self.inviter_personne("bob@recette.test").await?;
        let lien = invitation(&self.json()?)?;
        self.configurer_adresse("Bob", Some(lien)).await?;
        self.valider_ouverture()
    }

    async fn boite_privee(&mut self, adresse: &str) -> Result<(), Problem> {
        let url = format!("http://{}/api/v1/accounts", self.address);
        self.send(
            self.client
                .get(url)
                .header("cookie", self.session.cookie().unwrap_or_default()),
        )
        .await?;
        verifier_boite(&self.json()?, adresse)
    }

    async fn relance(&mut self) -> Result<(), Problem> {
        self.restart_service().await?;
        self.configurer_adresse("Carol", None).await
    }

    async fn bienvenue(&mut self, action: &str) -> Result<(), Problem> {
        self.send(
            self.client
                .post(format!("http://{}/api/v1/welcome", self.address))
                .header("cookie", self.session.cookie().unwrap_or_default())
                .json(&json!({"action":action,"sujet":"bienvenue"})),
        )
        .await?;
        self.valider_ouverture()
    }

    pub(super) async fn installation_step(
        &mut self,
        text: &str,
        example: &Example,
    ) -> Result<bool, Problem> {
        let resultat = match text {
            "Alice installe Pli en indiquant les serveurs de réception et d’envoi" => {
                self.premier_acces().await
            }
            "Alice invite Bob qui configure sa propre boîte" => self.ouvrir_invitation().await,
            "j’accepte la lettre de bienvenue de Pli" => self.bienvenue("accepter").await,
            "je lis la lettre de bienvenue de Pli" => self.bienvenue("lire").await,
            "je passe la visite de Pli" => self.bienvenue("passer").await,
            "Bob tente une autre invitation" => self.inviter_personne("carol@recette.test").await,
            "je relance le service et ouvre à nouveau le premier assistant" => {
                self.relance().await
            }
            _ => {
                if let Some(key) = parameter(text, "je retrouve les lettres de Pli ") {
                    verifier_lettres(&self.json()?, example_value(example, key)?)?;
                    return Ok(true);
                }
                let Some(key) = parameter(text, "Bob retrouve uniquement la boîte ") else {
                    return Ok(false);
                };
                self.boite_privee(example_value(example, key)?).await
            }
        };
        resultat.map(|()| true)
    }
}

fn verifier_lettres(body: &Value, attendu: &str) -> Result<(), Problem> {
    let lettres = body
        .as_array()
        .ok_or_else(|| Problem::Step("Lettres absentes".into()))?;
    if lettres.is_empty() {
        return expect("aucune", attendu);
    }
    let sujets = lettres
        .iter()
        .map(|l| l["sujet"].as_str().unwrap_or_default())
        .collect::<Vec<_>>()
        .join(" ");
    expect(sujets.as_str(), attendu)
}

#[tokio::test]
async fn la_verification_des_lettres_est_une_etape_reconnue() {
    let mut monde = World::new("127.0.0.1:0".parse().unwrap()).unwrap();
    monde.response = Some((StatusCode::OK, "[]".into()));
    let etape = "je retrouve les lettres de Pli <liste>";
    let mut exemple = Example::new();
    exemple.insert("liste".into(), "aucune".into());
    monde.step(etape, &exemple).await.unwrap();
    exemple.insert("liste".into(), "bienvenue".into());
    assert!(monde.step(etape, &exemple).await.is_err());
}

#[test]
fn les_conseils_sont_distincts_de_la_bienvenue() {
    let lettres = json!([{"sujet":"bienvenue"},{"sujet":"tri"}]);
    verifier_lettres(&lettres, "bienvenue tri").unwrap();
    assert!(verifier_lettres(&lettres, "bienvenue").is_err());
    verifier_lettres(&json!([]), "aucune").unwrap();
    assert!(verifier_lettres(&json!([]), "bienvenue").is_err());
    assert!(verifier_lettres(&json!({}), "aucune").is_err());
}

fn verifier_boite(body: &Value, adresse: &str) -> Result<(), Problem> {
    let adresses = body["boites"]
        .as_array()
        .ok_or_else(|| Problem::Step("Liste absente".into()))?;
    expect(adresses.len(), 1)?;
    expect(adresses[0]["adresse"].as_str().unwrap_or_default(), adresse)?;
    expect(
        body.get("administrateur")
            .and_then(Value::as_bool)
            .unwrap_or_default(),
        false,
    )
}

#[test]
fn la_boite_invitee_est_seule_et_ne_peut_pas_inviter() {
    let bob = "bob@recette.test";
    let compte = json!({"boites":[{"adresse":bob}]});
    assert!(verifier_boite(&compte, bob).is_ok());
    assert!(verifier_boite(&compte, "autre@recette.test").is_err());
    assert!(verifier_boite(&json!({"boites":[]}), bob).is_err());
    assert!(
        verifier_boite(
            &json!({"boites":[{"adresse":bob}],"administrateur":true}),
            bob
        )
        .is_err()
    );
}

fn invitation(reponse: &Value) -> Result<String, Problem> {
    reponse["invitation"]
        .as_str()
        .map(str::to_owned)
        .ok_or_else(|| Problem::Step("Invitation absente".into()))
}

#[tokio::test]
async fn le_refus_d_inviter_est_une_etape_reconnue() {
    let api = axum::Router::new().route(
        "/api/v1/invitations",
        axum::routing::post(async || StatusCode::FORBIDDEN),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mut monde = World::new(listener.local_addr().unwrap()).unwrap();
    tokio::select! {
        _ = axum::serve(listener, api) => panic!("Service de test arrêté"),
        () = async {
            monde.step("Bob tente une autre invitation", &Example::new()).await.unwrap();
            assert_eq!(monde.response().unwrap().0, StatusCode::FORBIDDEN);
        } => {}
    }
}
