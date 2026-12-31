mod adresses;
mod comptes;
mod diagnostic;
mod exploitation;
mod federation;
mod metriques;
mod profiles;
#[cfg(test)]
mod tests;

pub(crate) use adresses::{destinations, publique};
pub(crate) use diagnostic::{ImapSession, LoginFailure, login_mailbox};
#[cfg(test)]
pub(crate) use profiles::for_domain;
pub(crate) use profiles::{Endpoint, Profile, Server, TlsMode, for_mailbox, save};

use std::{env, path::Path as Chemin, sync::Arc};

use axum::{
    Json, Router,
    extract::{Path, Request, State, rejection::JsonRejection},
    http::{
        StatusCode,
        header::{AUTHORIZATION, CONTENT_TYPE, WWW_AUTHENTICATE},
    },
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post, put},
};
use ring::aead::LessSafeKey;
use serde::{Deserialize, Serialize};
use subtle::ConstantTimeEq;

use crate::preferences::Globaux;
use crate::{
    Error,
    db::Database,
    http::{ApiError, api_error, unavailable},
    recherche::Reconstructions,
    sync::Synchronizer,
};
use diagnostic::{Credentials, Diagnostic, diagnose};

#[derive(Default)]
pub struct AdminConfig {
    token: Option<String>,
    pub(crate) allow_test: bool,
    /// API Infomaniak à joindre, celle de l’hébergeur si rien ne la remplace.
    pub(crate) infomaniak_api: Option<String>,
}

impl AdminConfig {
    pub fn new(token: Option<String>, allow_test: bool) -> Self {
        Self {
            token: token.filter(|t| !t.trim().is_empty()),
            allow_test,
            infomaniak_api: None,
        }
    }

    /// Remplace l’API Infomaniak, par exemple par la fausse API de la recette.
    pub fn with_infomaniak_api(mut self, url: impl Into<String>) -> Self {
        self.infomaniak_api = Some(url.into());
        self
    }

    pub(crate) fn from_env() -> Self {
        Self::new(
            env::var("WEBMAIL_ADMIN_TOKEN").ok(),
            env::var("WEBMAIL_ALLOW_TEST_PROFILE").as_deref() == Ok("1"),
        )
        .with_infomaniak_api_var(env::var("WEBMAIL_INFOMANIAK_API").ok().as_deref())
    }

    /// Lit `WEBMAIL_INFOMANIAK_API` : vide ou absente, elle garde l’API d’Infomaniak.
    fn with_infomaniak_api_var(self, url: Option<&str>) -> Self {
        match url.map(str::trim) {
            Some(url) if !url.is_empty() => self.with_infomaniak_api(url),
            _ => self,
        }
    }
}

#[derive(Clone)]
struct Admin {
    db: Arc<Database>,
    config: Arc<AdminConfig>,
    sync: Arc<Synchronizer>,
    index: Reconstructions,
    /// Clé du serveur, qui scelle le secret client du fournisseur d’identité.
    cle: Option<LessSafeKey>,
    federation: Arc<crate::session::federation::Http>,
}

pub(super) fn router(
    db: Arc<Database>,
    config: AdminConfig,
    sync: Arc<Synchronizer>,
    (cle, federation): (Option<LessSafeKey>, Arc<crate::session::federation::Http>),
) -> Router<Arc<Database>> {
    let admin = Admin {
        db,
        config: Arc::new(config),
        sync,
        index: Reconstructions::default(),
        cle,
        federation,
    };
    Router::new()
        .route("/servers", get(list).post(create))
        .route("/servers/test", post(test))
        .route("/servers/{id}", put(update))
        .route("/servers/{id}/accounts", get(comptes_du_profil))
        .route("/servers/{id}/deactivate", post(desactiver))
        .route("/accounts", get(exploitation))
        .route("/accounts/{id}/folders/{dossier}/resync", post(relancer))
        .route("/accounts/{id}/search-index/rebuild", post(reconstruire))
        .route("/logs", get(journal))
        .route("/metrics", get(metriques))
        .route("/preferences", get(reglages).put(regler_reglages))
        .route("/integrations", get(integrations).put(regler_integrations))
        .route(
            "/federation",
            get(federation::lire)
                .put(federation::regler)
                .delete(federation::retirer),
        )
        .fallback(async || {
            api_error(
                StatusCode::NOT_FOUND,
                "not_found",
                "Route d’administration inconnue.",
            )
        })
        .layer(middleware::from_fn_with_state(
            admin.config.clone(),
            authorize,
        ))
        .with_state(admin)
}

async fn authorize(
    State(config): State<Arc<AdminConfig>>,
    request: Request,
    next: Next,
) -> Response {
    let credentials = request
        .headers()
        .get(AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split_once(' '));
    if let (Some(expected), Some((scheme, token))) = (&config.token, credentials)
        && scheme.eq_ignore_ascii_case("Bearer")
        && bool::from(expected.as_bytes().ct_eq(token.as_bytes()))
    {
        return next.run(request).await;
    }
    let mut response = api_error(
        StatusCode::UNAUTHORIZED,
        "unauthorized",
        "Jeton d’administration requis ou incorrect.",
    )
    .into_response();
    response.headers_mut().insert(
        WWW_AUTHENTICATE,
        axum::http::HeaderValue::from_static("Bearer"),
    );
    response
}

#[derive(Serialize)]
struct Catalog {
    servers: Vec<Server>,
    presets: Vec<Profile>,
}

async fn list(State(admin): State<Admin>) -> Result<Json<Catalog>, ApiError> {
    let servers = tokio::task::spawn_blocking(move || -> Result<_, Error> {
        let reader = admin.db.reader()?;
        Ok(profiles::list(&reader)?)
    })
    .await
    .map_err(unavailable)?
    .map_err(unavailable)?;
    Ok(Json(Catalog {
        servers,
        presets: Profile::presets(admin.config.allow_test),
    }))
}

#[derive(Deserialize)]
struct Candidate {
    profile: Profile,
    credentials: Credentials,
}

type Input = Result<Json<Candidate>, JsonRejection>;

impl Candidate {
    fn read(input: Input, allow_test: bool) -> Result<Self, ApiError> {
        let invalid =
            |message| api_error(StatusCode::UNPROCESSABLE_ENTITY, "invalid_profile", message);
        let Json(candidate) =
            input.map_err(|_| invalid("Profil ou identifiants de test mal formés."))?;
        candidate.profile.validate(allow_test).map_err(invalid)?;
        if candidate.credentials.username.trim().is_empty()
            || candidate.credentials.password.is_empty()
        {
            return Err(invalid("Les identifiants du test sont requis."));
        }
        Ok(candidate)
    }

    async fn diagnostic(&self) -> Diagnostic {
        diagnose(&self.profile, &self.credentials).await
    }
}

async fn test(State(admin): State<Admin>, input: Input) -> Result<Json<Diagnostic>, ApiError> {
    Ok(Json(
        Candidate::read(input, admin.config.allow_test)?
            .diagnostic()
            .await,
    ))
}

async fn create(State(admin): State<Admin>, input: Input) -> Result<Response, ApiError> {
    persist(admin, None, input).await
}

async fn update(
    State(admin): State<Admin>,
    Path(id): Path<i64>,
    input: Input,
) -> Result<Response, ApiError> {
    persist(admin, Some(id), input).await
}

#[derive(Serialize)]
struct SaveResult {
    diagnostic: Diagnostic,
    server: Option<Server>,
}

async fn persist(admin: Admin, id: Option<i64>, input: Input) -> Result<Response, ApiError> {
    let candidate = Candidate::read(input, admin.config.allow_test)?;
    let profil = candidate.profile.clone();
    let (doublon, coupes) = base(&admin, move |db| {
        let lecture = db.reader()?;
        Ok((
            profiles::externes_en_double(&lecture, id, &profil)?,
            comptes::coupes(&lecture, id, profil.active)?,
        ))
    })
    .await?;
    if doublon {
        return Err(api_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "boites_externes_en_double",
            "Un autre profil actif accepte déjà les boîtes externes.",
        ));
    }
    if !coupes.is_empty() {
        return Ok(a_confirmer(
            "desactivation_a_confirmer",
            "Désactiver ce profil coupe ces comptes. Confirmez la désactivation.",
            coupes,
        ));
    }
    let diagnostic = candidate.diagnostic().await;
    if !diagnostic.passed() {
        return Ok((
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(serde_json::json!({
                "code": "diagnostic_failed",
                "message": "Le diagnostic a échoué.",
                "diagnostic": diagnostic,
                "server": null,
            })),
        )
            .into_response());
    }
    let server = tokio::task::spawn_blocking(move || {
        let writer = admin.db.writer()?;
        profiles::save(&writer, id, candidate.profile)
    })
    .await
    .map_err(unavailable)?
    .map_err(unavailable)?
    .ok_or_else(|| api_error(StatusCode::NOT_FOUND, "not_found", "Profil introuvable."))?;
    let status = if id.is_some() {
        StatusCode::OK
    } else {
        StatusCode::CREATED
    };
    Ok((
        status,
        Json(SaveResult {
            diagnostic,
            server: Some(server),
        }),
    )
        .into_response())
}

/// Exécute une lecture ou une écriture de la base hors du fil asynchrone.
async fn base<T: Send + 'static>(
    admin: &Admin,
    travail: impl FnOnce(&Database) -> Result<T, Error> + Send + 'static,
) -> Result<T, ApiError> {
    let db = admin.db.clone();
    tokio::task::spawn_blocking(move || travail(&db))
        .await
        .map_err(unavailable)?
        .map_err(unavailable)
}

/// Réglages de l’instance, et ce que chaque compte peut en surcharger.
/// Les intégrations que l’administration permet.
#[derive(Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
struct Integrations {
    kdrive: bool,
}

async fn integrations(State(admin): State<Admin>) -> Result<Json<Integrations>, ApiError> {
    base(&admin, |db| {
        let kdrive = crate::kdrive::stockage::active(&*db.reader()?)?;
        Ok(Integrations { kdrive })
    })
    .await
    .map(Json)
}

async fn regler_integrations(
    State(admin): State<Admin>,
    entree: Result<Json<Integrations>, JsonRejection>,
) -> Result<Json<Integrations>, ApiError> {
    let Ok(Json(voulues)) = entree else {
        return Err(api_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "reglage_invalide",
            "Réglage des intégrations invalide.",
        ));
    };
    base(&admin, move |db| {
        crate::kdrive::stockage::activer(&*db.writer()?, voulues.kdrive)?;
        Ok(voulues)
    })
    .await
    .map(Json)
}

async fn reglages(State(admin): State<Admin>) -> Result<Json<Globaux>, ApiError> {
    base(&admin, |db| {
        crate::preferences::stockage::globaux(&*db.reader()?)
    })
    .await
    .map(Json)
}

async fn regler_reglages(
    State(admin): State<Admin>,
    entree: Result<Json<Globaux>, JsonRejection>,
) -> Result<Json<Globaux>, ApiError> {
    let Json(globaux) = entree
        .ok()
        .filter(|Json(g)| {
            g.lignes_par_page
                .valeur
                .is_none_or(|n| crate::preferences::LIGNES.contains(&n))
        })
        .ok_or_else(|| {
            api_error(
                StatusCode::UNPROCESSABLE_ENTITY,
                "reglage_invalide",
                "Réglage de l’instance invalide.",
            )
        })?;
    base(&admin, move |db| {
        crate::preferences::stockage::regler_globaux(db, &globaux)?;
        crate::preferences::stockage::globaux(&*db.reader()?)
    })
    .await
    .map(Json)
}

fn introuvable(code: &'static str, message: &'static str) -> ApiError {
    api_error(StatusCode::NOT_FOUND, code, message)
}

fn a_confirmer(code: &str, message: &str, comptes: Vec<comptes::Compte>) -> Response {
    (
        StatusCode::CONFLICT,
        Json(serde_json::json!({ "code": code, "message": message, "comptes": comptes })),
    )
        .into_response()
}

#[derive(Serialize)]
struct Comptes {
    comptes: Vec<comptes::Compte>,
}

/// Comptes qu’une désactivation du profil couperait.
async fn comptes_du_profil(
    State(admin): State<Admin>,
    Path(id): Path<i64>,
) -> Result<Json<Comptes>, ApiError> {
    base(&admin, move |db| {
        let lecture = db.reader()?;
        if !profiles::list(&lecture)?.iter().any(|s| s.id == id) {
            return Ok(None);
        }
        Ok(Some(comptes::du_profil(&lecture, id)?))
    })
    .await?
    .map(|comptes| Json(Comptes { comptes }))
    .ok_or_else(|| introuvable("not_found", "Profil introuvable."))
}

#[derive(Deserialize)]
struct Confirmation {
    comptes: Vec<i64>,
}

/// Désactive un profil après confirmation de ses comptes, sans diagnostic : la messagerie
/// n’a pas à répondre pour qu’on cesse de l’utiliser.
async fn desactiver(
    State(admin): State<Admin>,
    Path(id): Path<i64>,
    input: Result<Json<Confirmation>, JsonRejection>,
) -> Result<Response, ApiError> {
    let Json(confirmation) = input.map_err(|_| {
        api_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "confirmation_invalide",
            "Nommez les comptes que la désactivation coupe.",
        )
    })?;
    let issue = base(&admin, move |db| {
        Ok(comptes::desactiver(
            &*db.writer()?,
            id,
            &confirmation.comptes,
        )?)
    })
    .await?;
    match issue {
        comptes::Desactivation::Introuvable => Err(introuvable("not_found", "Profil introuvable.")),
        comptes::Desactivation::AConfirmer(comptes) => Ok(a_confirmer(
            "comptes_modifies",
            "Les comptes du profil ont changé. Confirmez de nouveau.",
            comptes,
        )),
        comptes::Desactivation::Faite(server) => Ok(Json(server).into_response()),
    }
}

fn donnees(db: &Database) -> std::path::PathBuf {
    db.fichiers()
        .parent()
        .unwrap_or(Chemin::new("."))
        .to_path_buf()
}

async fn exploitation(
    State(admin): State<Admin>,
) -> Result<Json<exploitation::Exploitation>, ApiError> {
    let (etat, index) = (admin.sync.etat(), admin.index.clone());
    base(&admin, move |db| {
        Ok(exploitation::lire(
            &*db.reader()?,
            &etat,
            &index,
            &donnees(db),
        )?)
    })
    .await
    .map(Json)
}

/// Relance la vérification d’un dossier du compte.
async fn relancer(
    State(admin): State<Admin>,
    Path((compte, dossier)): Path<(i64, i64)>,
) -> Result<StatusCode, ApiError> {
    let existe = base(&admin, move |db| {
        Ok(db.reader()?.query_row(
            "SELECT EXISTS(SELECT 1 FROM folders WHERE id=?2 AND account_id=?1)",
            [compte, dossier],
            |r| r.get::<_, bool>(0),
        )?)
    })
    .await?;
    if !existe {
        return Err(introuvable(
            "dossier_introuvable",
            "Ce dossier n’appartient pas à ce compte.",
        ));
    }
    admin.sync.relancer(compte, dossier).map_err(unavailable)?;
    Ok(StatusCode::ACCEPTED)
}

/// Lance la reconstruction de l’index de recherche du compte.
async fn reconstruire(
    State(admin): State<Admin>,
    Path(compte): Path<i64>,
) -> Result<StatusCode, ApiError> {
    let existe = base(&admin, move |db| {
        Ok(db.reader()?.query_row(
            "SELECT EXISTS(SELECT 1 FROM accounts WHERE id=?1)",
            [compte],
            |r| r.get::<_, bool>(0),
        )?)
    })
    .await?;
    if !existe {
        return Err(introuvable("compte_introuvable", "Compte introuvable."));
    }
    if !admin.index.lancer(admin.db.clone(), compte) {
        return Err(api_error(
            StatusCode::CONFLICT,
            "reconstruction_en_cours",
            "La reconstruction de cet index est déjà en cours.",
        ));
    }
    Ok(StatusCode::ACCEPTED)
}

#[derive(Serialize)]
struct Journal {
    lignes: Vec<String>,
}

async fn journal() -> Json<Journal> {
    Json(Journal {
        lignes: crate::journal::lire(),
    })
}

async fn metriques(State(admin): State<Admin>) -> Result<Response, ApiError> {
    let (etat, index) = (admin.sync.etat(), admin.index.clone());
    let (exploitation, actifs) = base(&admin, move |db| {
        let lecture = db.reader()?;
        let actifs = profiles::list(&lecture)?
            .iter()
            .filter(|s| s.profile.active)
            .count();
        Ok((
            exploitation::lire(&lecture, &etat, &index, &donnees(db))?,
            actifs,
        ))
    })
    .await?;
    Ok((
        [(CONTENT_TYPE, "text/plain; version=0.0.4; charset=utf-8")],
        metriques::rendre(&exploitation, actifs, crate::horloge::maintenant()),
    )
        .into_response())
}
