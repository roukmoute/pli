//! Première installation et inscriptions privées. Le lien d’invitation autorise
//! une adresse précise, sans donner de droit sur les autres boîtes.
mod invitations;
mod stockage;
#[cfg(test)]
mod tests;

use super::*;
use axum::{
    Extension,
    extract::{ConnectInfo, DefaultBodyLimit},
    http::uri::Authority,
};
use rusqlite::Connection;
use serde::Serialize;
use std::net::SocketAddr;
pub(super) use stockage::neuve;
use stockage::occupee;
pub(crate) use stockage::{secret_smtp, sur_invitation};
use subtle::ConstantTimeEq;

pub(super) fn router(sessions: Arc<Sessions>) -> Router<Arc<Database>> {
    Router::new()
        .route("/v1/installation/etat", post(etat))
        .route("/v1/installation", post(installer))
        .with_state(sessions)
        .merge(invitations::routes())
        .layer(DefaultBodyLimit::max(16 * 1024))
}

pub(crate) fn annoncer(db: &Database, config: &SessionConfig) -> Result<(), Error> {
    if neuve(&*db.reader()?)? {
        // Hors de tracing, pour que le journal consultable dans Pli ne reçoive pas le code.
        eprintln!(
            "Première installation de Pli à distance — code privé pour ce démarrage : {}",
            config.installation.encode()
        );
    }
    Ok(())
}

type Pair = Option<Extension<ConnectInfo<SocketAddr>>>;

// L’installation directe n’est ouverte qu’au navigateur local. Derrière un
// proxy ou sur un hôte public on doit prouver l’accès à la console de démarrage.
fn local(pair: &Pair, headers: &HeaderMap) -> bool {
    let Some(Extension(ConnectInfo(peer))) = pair else {
        return false;
    };
    let Some(host) = headers.get("host").and_then(|v| v.to_str().ok()) else {
        return false;
    };
    peer.ip().is_loopback()
        && host
            .parse::<Authority>()
            .is_ok_and(|h| matches!(h.host(), "localhost" | "127.0.0.1" | "[::1]"))
        && headers.get("origin").is_some_and(|o| {
            o == format!("http://{host}").as_str() || o == format!("https://{host}").as_str()
        })
        && !headers
            .keys()
            .any(|k| k == "forwarded" || k.as_str().starts_with("x-forwarded-"))
}

fn invalide() -> ApiError {
    api_error(
        StatusCode::UNPROCESSABLE_ENTITY,
        "configuration_invalide",
        "Vérifiez votre nom, votre adresse et les paramètres des serveurs.",
    )
}
fn ferme() -> ApiError {
    api_error(
        StatusCode::FORBIDDEN,
        "installation_fermee",
        "Cet accès à la configuration n’est plus valide.",
    )
}
fn deja_inscrite() -> ApiError {
    api_error(
        StatusCode::CONFLICT,
        "adresse_utilisee",
        "Cette adresse est déjà configurée.",
    )
}
fn boite(adresse: &str) -> Result<Mailbox, ApiError> {
    Mailbox::parse(adresse)
        .filter(|m| m.address.parse::<lettre::Address>().is_ok())
        .ok_or_else(invalide)
}

#[derive(Deserialize)]
struct Acces {
    invitation: Option<String>,
    code: Option<String>,
}

enum Autorisation {
    Premiere,
    Invite(Token),
}

impl Acces {
    fn autoriser(&self, s: &Sessions, direct: bool) -> Result<Autorisation, ApiError> {
        if let Some(lien) = &self.invitation {
            return Token::parse(lien)
                .map(Autorisation::Invite)
                .ok_or_else(ferme);
        }
        if direct
            || self.code.as_ref().is_some_and(|v| {
                bool::from(
                    v.as_bytes()
                        .ct_eq(s.config.installation.encode().as_bytes()),
                )
            })
        {
            return Ok(Autorisation::Premiere);
        }
        Err(api_error(
            StatusCode::FORBIDDEN,
            "code_invalide",
            "Vérifiez le code d’installation affiché au démarrage de Pli.",
        ))
    }
}

#[derive(Serialize)]
struct Etat {
    premiere: bool,
    code_requis: bool,
    adresse: Option<String>,
    banc: bool,
}

async fn etat(
    State(s): State<Arc<Sessions>>,
    pair: Pair,
    headers: HeaderMap,
    Json(input): Json<Acces>,
) -> Result<Json<Etat>, ApiError> {
    let invite = input.invitation.is_some();
    if invite {
        verifier_deconnexion(&s, &headers).await?;
    }
    let (premiere, adresse) = database(&s.db, move |db| {
        let db = db.reader()?;
        let adresse = input
            .invitation
            .as_deref()
            .and_then(Token::parse)
            .map(|t| invitations::adresse(&db, &t))
            .transpose()?
            .flatten();
        Ok((neuve(&db)?, adresse))
    })
    .await?;
    if invite && adresse.is_none() {
        return Err(ferme());
    }
    Ok(Json(Etat {
        premiere,
        code_requis: premiere && !local(&pair, &headers),
        adresse,
        banc: s.allow_test,
    }))
}

#[derive(Deserialize)]
struct Smtp {
    identifiant: String,
    secret: String,
}

#[derive(Deserialize)]
struct Configuration {
    #[serde(flatten)]
    acces: Acces,
    nom: String,
    adresse: String,
    secret: String,
    imap: admin::Endpoint,
    smtp: admin::Endpoint,
    envoi: Option<Smtp>,
}

struct Inscription {
    nom: String,
    boite: Mailbox,
    secret: String,
    profil: admin::Profile,
    envoi: Option<Smtp>,
}

fn ligne(s: &str) -> bool {
    !s.trim().is_empty() && !s.chars().any(char::is_control)
}

impl Configuration {
    fn valider(self, banc: bool) -> Result<Inscription, ApiError> {
        let boite = boite(&self.adresse)?;
        let nom = self.nom.trim().to_owned();
        if !ligne(&nom) || nom.chars().count() > 100 || self.secret.is_empty() {
            return Err(invalide());
        }
        if let Some(envoi) = &self.envoi
            && (!ligne(&envoi.identifiant) || envoi.secret.is_empty())
        {
            return Err(invalide());
        }
        let local_test = banc && self.imap.host == "127.0.0.1" && self.smtp.host == "127.0.0.1";
        let profil = admin::Profile {
            name: format!("Pli · {}", boite.address),
            imap: self.imap,
            smtp: self.smtp,
            domains: vec![],
            active: true,
            auto_provisioning: false,
            external_mailboxes: false,
            local_test,
        };
        profil.validate(banc).map_err(|_| invalide())?;
        Ok(Inscription {
            nom,
            boite,
            secret: self.secret,
            profil,
            envoi: self.envoi,
        })
    }
}

impl Inscription {
    async fn verifier(&self) -> Result<admin::ImapSession, ApiError> {
        let adresse = &self.boite.address;
        let (login, secret) = self
            .envoi
            .as_ref()
            .map(|s| (&s.identifiant, &s.secret))
            .unwrap_or((adresse, &self.secret));
        let (imap, smtp) = tokio::join!(
            admin::login_mailbox(&self.profil, adresse, &self.secret),
            crate::sync::tester_relais(&self.profil, login.clone(), secret.clone())
        );
        let session = imap.map_err(|_| {
            api_error(
                StatusCode::UNPROCESSABLE_ENTITY,
                "imap_refuse",
                "Vérifiez le serveur IMAP et les identifiants de votre boîte.",
            )
        })?;
        if !smtp {
            return Err(api_error(
                StatusCode::UNPROCESSABLE_ENTITY,
                "smtp_refuse",
                "Vérifiez le serveur SMTP et les identifiants d’envoi.",
            ));
        }
        Ok(session)
    }
}

async fn verifier_deconnexion(s: &Sessions, headers: &HeaderMap) -> Result<(), ApiError> {
    if let Some(t) = cookie_token(headers)
        && database(&s.db, move |db| {
            Ok(store::current(&*db.reader()?, &t, None)?.is_some())
        })
        .await?
    {
        return Err(api_error(
            StatusCode::CONFLICT,
            "deja_connecte",
            "Ouvrez cette invitation dans une fenêtre privée ou déconnectez-vous d’abord.",
        ));
    }
    Ok(())
}

async fn installer(
    State(s): State<Arc<Sessions>>,
    pair: Pair,
    headers: HeaderMap,
    input: Result<Json<Configuration>, JsonRejection>,
) -> Result<Response, ApiError> {
    let Json(input) = input.map_err(|_| invalide())?;
    let droit = input.acces.autoriser(&s, local(&pair, &headers))?;
    verifier_deconnexion(&s, &headers).await?;
    let personne = input.valider(s.allow_test)?;
    let adresse = personne.boite.address.clone();
    let droit = database(&s.db, move |db| {
        Ok(droit.verifier(&*db.reader()?, &adresse)?.map(|()| droit))
    })
    .await??;
    let (id, adresse, imap) = creer_compte(&s, droit, personne).await?;
    s.sync.on_login(id, imap, false).await.map_err(|_| {
        api_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "compte_cree",
            "Compte créé. Reconnectez-vous pour reprendre la synchronisation.",
        )
    })?;
    ouvrir_session(&s, &headers, id, adresse, false, None).await
}

async fn creer_compte(
    s: &Sessions,
    droit: Autorisation,
    personne: Inscription,
) -> Result<(i64, String, admin::ImapSession), ApiError> {
    let imap = personne.verifier().await?;
    let adresse = personne.boite.address.clone();
    let cle = s.config.key.clone().ok_or_else(unavailable)?;
    let id = database(&s.db, move |db| {
        stockage::inscrire(&mut *db.writer()?, &cle, droit, personne)
    })
    .await??;
    Ok((id, adresse, imap))
}
