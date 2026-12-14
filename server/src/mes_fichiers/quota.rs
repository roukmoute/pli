//! Quota de chaque compte : ses fichiers et les pièces de ses brouillons, tous gardés sur le
//! serveur, se partagent le même espace.

use std::env;

use axum::{
    Json,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use rusqlite::{Connection, params};
use serde::Serialize;
use serde_json::json;

use crate::Error;

/// Espace de chaque compte, en octets.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Quota(pub u64);

const MEGA: u64 = 1024 * 1024;

impl Quota {
    pub(crate) fn from_env() -> Result<Self, Error> {
        Self::parse(env::var("WEBMAIL_FILES_QUOTA_MB").ok().as_deref())
    }

    pub(crate) fn parse(mo: Option<&str>) -> Result<Self, Error> {
        let mo = mo.filter(|valeur| !valeur.is_empty()).unwrap_or("1024");
        match mo.parse::<u64>() {
            Ok(mo) if (1..=1_048_576).contains(&mo) => Ok(Self(mo * MEGA)),
            _ => Err("WEBMAIL_FILES_QUOTA_MB doit être un entier de 1 à 1048576.".into()),
        }
    }
}

/// Espace d’un compte : ce qu’il occupe et ce que le quota lui accorde, en octets.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub(crate) struct Espace {
    pub utilise: u64,
    pub quota: u64,
}

impl Espace {
    pub(crate) fn libre(self) -> u64 {
        self.quota.saturating_sub(self.utilise)
    }

    /// Vrai quand `taille` octets de plus dépasseraient le quota.
    pub(crate) fn manque(self, taille: u64) -> bool {
        taille > self.libre()
    }
}

/// Espace occupé par les fichiers du compte et les pièces de ses brouillons.
pub(crate) fn espace(db: &Connection, compte: i64, quota: Quota) -> rusqlite::Result<Espace> {
    let utilise: i64 = db.query_row(
        "SELECT (SELECT coalesce(sum(size), 0) FROM files WHERE account_id=?1)
              + (SELECT coalesce(sum(size), 0) FROM draft_attachments WHERE account_id=?1)",
        params![compte],
        |ligne| ligne.get(0),
    )?;
    Ok(Espace {
        utilise: u64::try_from(utilise).unwrap_or(0),
        quota: quota.0,
    })
}

/// Refus d’un ajout qui dépasserait le quota : il dit l’espace nécessaire et l’espace libre.
pub(crate) fn refus(espace: Espace, necessaire: u64) -> Response {
    (
        StatusCode::INSUFFICIENT_STORAGE,
        Json(json!({
            "code": "quota_depasse",
            "message": "L’espace de vos fichiers ne suffit pas.",
            "necessaire": necessaire,
            "libre": espace.libre(),
        })),
    )
        .into_response()
}
