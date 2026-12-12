//! Comptes vus par l’administration : un identifiant interne et une adresse masquée, jamais
//! le contenu d’une boîte.

use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use super::profiles::{self, Server};

/// Adresse réduite à la première lettre de sa partie locale et à son domaine.
pub(super) fn masquer(adresse: &str) -> String {
    let (locale, domaine) = adresse.rsplit_once('@').unwrap_or(("", adresse));
    let initiale = locale.chars().next().map(String::from).unwrap_or_default();
    format!("{initiale}…@{domaine}")
}

#[derive(Debug, PartialEq, Serialize)]
pub(super) struct Compte {
    pub id: i64,
    pub adresse: String,
}

/// Comptes rattachés au profil, dans l’ordre de leur identifiant.
pub(super) fn du_profil(db: &Connection, profil: i64) -> rusqlite::Result<Vec<Compte>> {
    db.prepare("SELECT id,address FROM accounts WHERE server_profile_id=?1 ORDER BY id")?
        .query_map([profil], |r| {
            Ok(Compte {
                id: r.get(0)?,
                adresse: masquer(&r.get::<_, String>(1)?),
            })
        })?
        .collect()
}

/// Comptes qu’une modification du profil `id` couperait : ceux d’un profil actif qu’elle
/// désactive. Une création ne touche aucun compte.
pub(super) fn coupes(
    db: &Connection,
    id: Option<i64>,
    actif: bool,
) -> rusqlite::Result<Vec<Compte>> {
    let Some(id) = id.filter(|_| !actif) else {
        return Ok(Vec::new());
    };
    let deja_actif: Option<bool> = db
        .query_row(
            "SELECT active FROM server_profiles WHERE id=?1",
            [id],
            |r| r.get(0),
        )
        .optional()?;
    match deja_actif {
        Some(true) => du_profil(db, id),
        _ => Ok(Vec::new()),
    }
}

pub(super) enum Desactivation {
    Introuvable,
    /// Les comptes confirmés ne sont plus ceux du profil : voici les comptes actuels.
    AConfirmer(Vec<Compte>),
    Faite(Server),
}

/// Désactive le profil si `confirmes` nomme exactement ses comptes actuels.
pub(super) fn desactiver(
    db: &Connection,
    id: i64,
    confirmes: &[i64],
) -> rusqlite::Result<Desactivation> {
    let tx = db.unchecked_transaction()?;
    if !tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM server_profiles WHERE id=?1)",
        [id],
        |r| r.get::<_, bool>(0),
    )? {
        return Ok(Desactivation::Introuvable);
    }
    let comptes = du_profil(&tx, id)?;
    let mut ids: Vec<i64> = comptes.iter().map(|c| c.id).collect();
    let mut annonces = confirmes.to_vec();
    ids.sort_unstable();
    annonces.sort_unstable();
    annonces.dedup();
    if ids != annonces {
        return Ok(Desactivation::AConfirmer(comptes));
    }
    tx.execute(
        "UPDATE server_profiles SET active=0 WHERE id=?1",
        params![id],
    )?;
    let server = profiles::list(&tx)?
        .into_iter()
        .find(|s| s.id == id)
        .ok_or(rusqlite::Error::QueryReturnedNoRows)?;
    tx.commit()?;
    Ok(Desactivation::Faite(server))
}
