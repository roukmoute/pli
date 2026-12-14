mod comptes;
pub(crate) mod etiquettes;
mod gestion;
mod secret;
mod store;
#[cfg(test)]
mod tests;

use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{FromRequestParts, State, rejection::JsonRejection},
    http::{
        HeaderMap, StatusCode,
        header::{COOKIE, SET_COOKIE},
        request::Parts,
    },
    response::{IntoResponse, Response},
    routing::post,
};
use serde::Deserialize;

use crate::{
    Error, admin,
    db::Database,
    http::{ApiError, api_error},
    sync::Synchronizer,
};
pub(crate) use comptes::reprendre_purge;
use secret::Token;
#[cfg(test)]
pub(crate) use secret::encrypt;
pub(crate) use secret::{Jeton, SessionConfig, chiffrer_jeton, dechiffrer_jeton, decrypt};
pub(crate) use store::CompteAuthentifie;
use store::Mailbox;

const COOKIE_NAME: &str = "__Host-pli_session";

struct Sessions {
    db: Arc<Database>,
    config: SessionConfig,
    allow_test: bool,
    sync: Arc<Synchronizer>,
}

pub(crate) fn router(
    db: Arc<Database>,
    config: SessionConfig,
    allow_test: bool,
    sync: Arc<Synchronizer>,
) -> Router<Arc<Database>> {
    let gestion = Arc::new(Sessions {
        db,
        config,
        allow_test,
        sync,
    });
    Router::new()
        .route(
            "/v1/session",
            post(open)
                .with_state(gestion.clone())
                .get(gestion::session)
                .delete(close),
        )
        .merge(gestion::router(gestion))
}

fn invalid() -> ApiError {
    api_error(
        StatusCode::UNAUTHORIZED,
        "identifiants_invalides",
        "Adresse ou secret de messagerie incorrect.",
    )
}

fn unavailable() -> ApiError {
    api_error(
        StatusCode::SERVICE_UNAVAILABLE,
        "service_indisponible",
        "Le service de messagerie est indisponible.",
    )
}

pub(crate) fn expired() -> ApiError {
    api_error(
        StatusCode::UNAUTHORIZED,
        "session_expiree",
        "Veuillez vous reconnecter.",
    )
}

async fn database<T: Send + 'static>(
    db: &Arc<Database>,
    action: impl FnOnce(&Database) -> Result<T, Error> + Send + 'static,
) -> Result<T, ApiError> {
    let db = Arc::clone(db);
    tokio::task::spawn_blocking(move || action(&db))
        .await
        .map_err(|_| unavailable())?
        .map_err(|_| unavailable())
}

fn cookie_token(headers: &HeaderMap) -> Option<Token> {
    let mut cookies = headers
        .get_all(COOKIE)
        .iter()
        .filter_map(|h| h.to_str().ok())
        .flat_map(|h| h.split(';'))
        .filter_map(|pair| pair.trim().split_once('='))
        .filter(|(name, _)| *name == COOKIE_NAME);
    let (_, value) = cookies.next()?;
    if cookies.next().is_some() {
        return None;
    }
    Token::parse(value)
}

/// La lecture commune vérifie cette session dans la même transaction que ses pages.
pub(crate) fn acces_reception(
    parts: &Parts,
) -> Result<(ring::digest::Digest, Option<i64>), ApiError> {
    Ok((
        cookie_token(&parts.headers).ok_or_else(expired)?.hash(),
        gestion::cible(parts)?,
    ))
}
pub(crate) use gestion::interdit;

/// Sans durée, le navigateur oublie le cookie à sa fermeture.
fn cookie(value: &str, max_age: Option<u32>) -> String {
    let duree = max_age
        .map(|s| format!("; Max-Age={s}"))
        .unwrap_or_default();
    format!("{COOKIE_NAME}={value}; Path=/; Secure; HttpOnly; SameSite=Strict{duree}")
}

impl FromRequestParts<Arc<Database>> for CompteAuthentifie {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, db: &Arc<Database>) -> Result<Self, ApiError> {
        gestion::resoudre(db, &parts.headers, gestion::cible(parts)?, true).await
    }
}

#[derive(Deserialize)]
struct Credentials {
    address: String,
    password: String,
    /// Seul un appareil de confiance garde la session après la fermeture du navigateur.
    #[serde(default)]
    appareil_de_confiance: bool,
}

/// Le profil n’ouvre pas de nouvelle boîte : seule l’administration peut le décider.
fn non_provisionnee() -> ApiError {
    api_error(
        StatusCode::FORBIDDEN,
        "boite_non_provisionnee",
        "Ce webmail n’ouvre plus de nouvelle boîte sur ce domaine. Adressez-vous à son administrateur.",
    )
}

async fn identifier(
    sessions: &Sessions,
    input: Credentials,
    gerant: Option<Token>,
) -> Result<(i64, String), ApiError> {
    let mailbox = Mailbox::parse(&input.address).ok_or_else(invalid)?;
    if input.password.is_empty() {
        return Err(invalid());
    }
    let key = sessions.config.key.as_ref().ok_or_else(unavailable)?;
    let domain = mailbox.domain.clone();
    let server = database(&sessions.db, move |db| {
        admin::for_domain(&*db.reader()?, &domain)
    })
    .await?
    .ok_or_else(invalid)?;
    server
        .profile
        .validate(sessions.allow_test)
        .map_err(|_| unavailable())?;
    let imap = admin::login_mailbox(&server.profile, &mailbox.address, &input.password)
        .await
        .map_err(|failure| match failure {
            admin::LoginFailure::InvalidCredentials => invalid(),
            admin::LoginFailure::Unavailable => unavailable(),
        })?;
    // Le refus ne vient qu’après le secret : il n’apprend l’état d’une boîte qu’à son titulaire.
    if !server.profile.auto_provisioning {
        let (profil, adresse) = (server.id, mailbox.address.clone());
        let connue = database(&sessions.db, move |db| {
            Ok(db.reader()?.query_row(
                "SELECT EXISTS(SELECT 1 FROM accounts WHERE server_profile_id=?1 AND address=?2)",
                rusqlite::params![profil, adresse],
                |r| r.get::<_, bool>(0),
            )?)
        })
        .await?;
        if !connue {
            return Err(non_provisionnee());
        }
    }
    let encrypted = secret::encrypt(key, server.id, &mailbox.address, input.password)
        .map_err(|_| unavailable())?;
    let address = mailbox.address.clone();
    let (account_id, has_marker) = database(&sessions.db, move |db| {
        store::attacher(
            &mut *db.writer()?,
            &mailbox,
            &server,
            &encrypted,
            gerant.as_ref(),
        )
    })
    .await?
    .ok_or_else(gestion::interdit)?;
    sessions
        .sync
        .on_login(account_id, imap, has_marker)
        .await
        .map_err(|_| unavailable())?;
    Ok((account_id, address))
}

async fn open(
    State(sessions): State<Arc<Sessions>>,
    headers: HeaderMap,
    input: Result<Json<Credentials>, JsonRejection>,
) -> Result<Response, ApiError> {
    let Json(input) = input.map_err(|_| invalid())?;
    let confiance = input.appareil_de_confiance;
    let (account_id, address) = identifier(&sessions, input, None).await?;
    let token = Token::generate().map_err(|_| unavailable())?;
    let ttl = sessions.config.ttl.get();
    let header = cookie(&token.encode(), confiance.then_some(ttl));
    let previous = cookie_token(&headers);
    let account = database(&sessions.db, move |db| {
        store::open(
            &mut *db.writer()?,
            account_id,
            address,
            &token,
            previous,
            ttl,
        )
    })
    .await?;
    Ok(([(SET_COOKIE, header)], current(account).await).into_response())
}

async fn current(account: CompteAuthentifie) -> Response {
    ([("x-pli-cache", account.contexte_cache())], Json(account)).into_response()
}

pub(crate) async fn contexte_compte(
    db: Arc<Database>,
    headers: &HeaderMap,
    compte: Option<i64>,
) -> Option<String> {
    let token = cookie_token(headers)?;
    database(&db, move |db| {
        Ok(store::current(&*db.reader()?, &token, compte)?)
    })
    .await
    .ok()
    .flatten()
    .map(|c| c.contexte_cache())
}

async fn close(State(db): State<Arc<Database>>, headers: HeaderMap) -> Result<Response, ApiError> {
    if let Some(token) = cookie_token(&headers) {
        database(&db, move |db| Ok(store::revoke(&*db.writer()?, &token)?)).await?;
    }
    Ok((StatusCode::NO_CONTENT, [(SET_COOKIE, cookie("", Some(0)))]).into_response())
}
