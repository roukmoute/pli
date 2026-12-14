//! Essai d’une diffusion des révisions hors du service, désactivé par défaut : sans
//! `WEBMAIL_DIFFUSION`, le flux SSE direct d’Axum reste seul. Avec
//! `WEBMAIL_DIFFUSION=mercure:<hub>`, chaque révision validée part au hub Mercure, sur un
//! sujet privé par compte. Avec `WEBMAIL_DIFFUSION=redis:<hôte:port>`, elle part sur Redis
//! Pub/Sub, que chaque instance relaie à ses flux SSE, et `/v1/changes` se garde dans Redis
//! par compte et par révision. Le journal durable des révisions reste la référence du
//! rattrapage.
mod jwt;
mod mercure;
mod redis;

use std::{env, sync::Arc};

use axum::{Extension, Json, Router, http::StatusCode, routing::get};
use tokio::sync::broadcast::error::RecvError;

use crate::{
    Error,
    db::Database,
    http::{ApiError, api_error},
    session::CompteAuthentifie,
};
pub(crate) use redis::Redis;

pub(crate) enum Diffusion {
    Mercure(Box<mercure::Mercure>),
    Redis(Arc<Redis>),
}

/// La diffusion réglée, partagée par l’API.
pub(crate) type Reglee = Option<Arc<Diffusion>>;

pub(crate) fn depuis_env(local: bool) -> Result<Option<Diffusion>, Error> {
    lire(env::var("WEBMAIL_DIFFUSION").ok().as_deref(), local)
}

fn lire(reglage: Option<&str>, local: bool) -> Result<Option<Diffusion>, Error> {
    match reglage.filter(|v| !v.is_empty()).map(|v| v.split_once(':')) {
        None => Ok(None),
        Some(Some(("mercure", hub))) => Ok(Some(Diffusion::Mercure(Box::new(
            mercure::Mercure::depuis_env(hub, local)?,
        )))),
        Some(Some(("redis", adresse))) => Ok(Some(Diffusion::Redis(Arc::new(Redis::new(adresse))))),
        Some(_) => Err("WEBMAIL_DIFFUSION vaut mercure:<hub> ou redis:<hôte:port>.".into()),
    }
}

impl Diffusion {
    /// Le cache des lectures coûteuses, avec Redis seulement.
    pub(crate) fn cache(&self) -> Option<&Redis> {
        match self {
            Self::Redis(redis) => Some(redis),
            Self::Mercure(_) => None,
        }
    }

    async fn publier(&self, compte: i64, revision: i64) -> Result<(), Error> {
        match self {
            Self::Mercure(mercure) => mercure.publier(compte, revision).await,
            Self::Redis(redis) => redis.publier(compte, revision).await,
        }
    }
}

/// Démarre le relais des révisions et, avec Redis, l’écoute des autres instances.
pub(crate) fn demarrer(diffusion: Diffusion, db: &Arc<Database>) -> Arc<Diffusion> {
    let diffusion = Arc::new(diffusion);
    if let Diffusion::Redis(redis) = &*diffusion {
        tokio::spawn(redis.clone().ecouter(db.clone()));
    }
    tokio::spawn(relayer(db.clone(), diffusion.clone()));
    diffusion
}

fn revision(db: &Database, compte: i64) -> Result<i64, Error> {
    Ok(db.reader()?.query_row(
        "SELECT revision FROM account_revisions WHERE account_id=?1",
        [compte],
        |r| r.get(0),
    )?)
}

async fn relayer(db: Arc<Database>, diffusion: Arc<Diffusion>) {
    let mut signal = db.revisions();
    loop {
        let compte = match signal.recv().await {
            Ok(compte) => compte,
            Err(RecvError::Lagged(_)) => continue,
            Err(RecvError::Closed) => return,
        };
        let base = db.clone();
        let Ok(Ok(revision)) = tokio::task::spawn_blocking(move || revision(&base, compte)).await
        else {
            continue;
        };
        // Une révision reçue d’une autre instance, ou déjà publiée, ne repart pas.
        if let Diffusion::Redis(redis) = &*diffusion
            && !redis.retenir(compte, revision)
        {
            continue;
        }
        if let Err(erreur) = diffusion.publier(compte, revision).await {
            tracing::warn!(%erreur, account_id = compte, "Révision non diffusée");
        }
    }
}

pub(crate) fn router() -> Router<Arc<Database>> {
    Router::new().route("/v1/diffusion", get(abonnement))
}

/// Le hub et le jeton qui suivent le seul compte de la session, avec Mercure.
async fn abonnement(
    compte: CompteAuthentifie,
    Extension(diffusion): Extension<Reglee>,
) -> Result<Json<mercure::Abonnement>, ApiError> {
    match diffusion.as_deref() {
        Some(Diffusion::Mercure(mercure)) => Ok(Json(
            mercure.abonnement(compte.account_id, compte.expires_at),
        )),
        _ => Err(api_error(
            StatusCode::NOT_FOUND,
            "not_found",
            "Aucun hub de diffusion n’est réglé.",
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lit_le_reglage_de_l_essai() {
        assert!(lire(None, true).unwrap().is_none());
        assert!(lire(Some(""), true).unwrap().is_none());
        assert!(matches!(
            lire(Some("redis:127.0.0.1:6379"), true).unwrap(),
            Some(Diffusion::Redis(_))
        ));
        for faux in ["kafka:x", "redis", "mercure"] {
            assert!(lire(Some(faux), true).is_err(), "{faux}");
        }
        // Sans ses clés, l’essai Mercure refuse de démarrer.
        assert!(lire(Some("mercure:http://127.0.0.1:1/.well-known/mercure"), true).is_err());
    }
}
