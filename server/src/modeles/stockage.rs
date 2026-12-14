//! Modèles de rédaction d’un compte, rangés par nom.

use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::Serialize;

use crate::horloge::maintenant;

/// Un modèle, tel que la rédaction et les réglages le montrent.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Modele {
    pub id: String,
    pub nom: String,
    pub objet: String,
    pub texte: String,
    /// HTML déjà assaini.
    pub html: String,
    pub modifie: i64,
}

/// Ce qu’un modèle contient, une fois vérifié et assaini.
pub(crate) struct Contenu {
    pub nom: String,
    pub objet: String,
    pub texte: String,
    pub html: String,
}

const COLONNES: &str = "id, name, subject, body_text, body_html, updated_at";

fn modele(ligne: &Row) -> rusqlite::Result<Modele> {
    Ok(Modele {
        id: ligne.get(0)?,
        nom: ligne.get(1)?,
        objet: ligne.get(2)?,
        texte: ligne.get(3)?,
        html: ligne.get(4)?,
        modifie: ligne.get(5)?,
    })
}

/// Les modèles du compte, par nom.
pub(crate) fn lister(db: &Connection, compte: i64) -> rusqlite::Result<Vec<Modele>> {
    db.prepare_cached(&format!(
        "SELECT {COLONNES} FROM templates WHERE account_id=?1 ORDER BY name COLLATE NOCASE, name"
    ))?
    .query_map(params![compte], modele)?
    .collect()
}

/// Vrai quand un autre modèle du compte porte déjà ce nom.
fn pris(db: &Connection, compte: i64, nom: &str, sauf: &str) -> rusqlite::Result<bool> {
    db.query_row(
        "SELECT 1 FROM templates WHERE account_id=?1 AND name=?2 AND id<>?3",
        params![compte, nom, sauf],
        |_| Ok(()),
    )
    .optional()
    .map(|trouve| trouve.is_some())
}

/// Enregistre un nouveau modèle, sauf si le compte en a déjà un de ce nom.
pub(crate) fn creer(
    db: &Connection,
    compte: i64,
    id: &str,
    contenu: &Contenu,
) -> rusqlite::Result<Option<Modele>> {
    if pris(db, compte, &contenu.nom, id)? {
        return Ok(None);
    }
    db.query_row(
        &format!(
            "INSERT INTO templates(account_id, id, name, subject, body_text, body_html,
                                   created_at, updated_at)
             VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7) RETURNING {COLONNES}"
        ),
        params![
            compte,
            id,
            contenu.nom,
            contenu.objet,
            contenu.texte,
            contenu.html,
            maintenant()
        ],
        modele,
    )
    .map(Some)
}

#[derive(Debug, PartialEq)]
pub(crate) enum Modification {
    Faite(Modele),
    Introuvable,
    NomPris,
}

/// Remplace le contenu du modèle. Les brouillons qui l’ont inséré n’en dépendent pas.
pub(crate) fn modifier(
    db: &Connection,
    compte: i64,
    id: &str,
    contenu: &Contenu,
) -> rusqlite::Result<Modification> {
    if pris(db, compte, &contenu.nom, id)? {
        return Ok(Modification::NomPris);
    }
    let modifie = db
        .query_row(
            &format!(
                "UPDATE templates SET name=?3, subject=?4, body_text=?5, body_html=?6, updated_at=?7
                 WHERE account_id=?1 AND id=?2 RETURNING {COLONNES}"
            ),
            params![
                compte,
                id,
                contenu.nom,
                contenu.objet,
                contenu.texte,
                contenu.html,
                maintenant()
            ],
            modele,
        )
        .optional()?;
    Ok(modifie.map_or(Modification::Introuvable, Modification::Faite))
}

/// Supprime le modèle ; faux s’il n’existe pas pour ce compte.
pub(crate) fn supprimer(db: &Connection, compte: i64, id: &str) -> rusqlite::Result<bool> {
    Ok(db.execute(
        "DELETE FROM templates WHERE account_id=?1 AND id=?2",
        params![compte, id],
    )? > 0)
}
