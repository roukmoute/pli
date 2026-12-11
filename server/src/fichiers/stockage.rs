//! Lecture de l’index des pièces pour la galerie.
use rusqlite::{Connection, params, types::Value};
use serde::{Deserialize, Serialize};

use super::{Identite, Tri};

/// Pièces des lettres lisibles du compte, hors brouillons, Corbeille et Indésirables, et
/// hors expéditeurs en attente ou refusés au tri.
const LISIBLES: &str = "FROM message_attachments a
    JOIN readable_messages r
      ON (r.account_id,r.folder_id,r.uidvalidity,r.uid)=(a.account_id,a.folder_id,a.uidvalidity,a.uid)
    JOIN folders f ON f.id=a.folder_id
    WHERE a.account_id=?1
      AND f.role IS NOT 'drafts' AND f.role IS NOT 'trash' AND f.role IS NOT 'junk'
      AND NOT EXISTS(SELECT 1 FROM sender_decisions d WHERE d.account_id=a.account_id
          AND d.address=r.sender_address AND d.state IN ('en_attente','refuse'))
      AND (?2 IS NULL OR a.family=?2)";

/// Valeur de tri d’une pièce : sa date, son nom en minuscules ou sa taille.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
enum Valeur {
    Nombre(i64),
    Texte(String),
}

impl From<Valeur> for Value {
    fn from(valeur: Valeur) -> Self {
        match valeur {
            Valeur::Nombre(n) => Value::Integer(n),
            Valeur::Texte(t) => Value::Text(t),
        }
    }
}

/// Place d’une pièce dans l’ordre de la galerie : sa valeur de tri, puis sa clé.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(super) struct Cle {
    valeur: Valeur,
    dossier: i64,
    generation: i64,
    uid: i64,
    partie: String,
}

#[derive(Serialize)]
pub(super) struct Personne {
    nom: Option<String>,
    adresse: Option<String>,
}

#[derive(Serialize)]
pub(super) struct Piece {
    /// Lettre source, sous l’identifiant de la lecture.
    message: String,
    fil: String,
    partie: String,
    nom: Option<String>,
    mime: String,
    #[serde(rename = "type")]
    famille: String,
    taille: i64,
    date: i64,
    expediteur: Personne,
}

#[derive(Serialize)]
pub(super) struct Expediteur {
    adresse: String,
    nom: Option<String>,
    pieces: i64,
}

impl Tri {
    /// Expression de la valeur de tri, et sens de l’ordre.
    fn ordre(self) -> (&'static str, &'static str, &'static str) {
        match self {
            Tri::Date => ("r.received_at", "DESC", "<"),
            Tri::Nom => ("lower(coalesce(a.name,''))", "ASC", ">"),
            Tri::Taille => ("a.size", "DESC", "<"),
        }
    }
}

/// Une page de pièces, et la clé de sa dernière quand d’autres suivent.
pub(super) fn pieces(
    db: &Connection,
    compte: i64,
    galerie: &Identite,
    apres: Option<&Cle>,
    taille: usize,
) -> rusqlite::Result<(Vec<Piece>, Option<Cle>)> {
    let (valeur, sens, avant) = galerie.tri.ordre();
    let sql = format!(
        "SELECT a.folder_id,a.uidvalidity,a.uid,a.part,a.name,a.mime,a.family,a.size,
                r.received_at,r.thread_id,r.sender_name,r.sender_address,{valeur}
         {LISIBLES}
           AND (?3 IS NULL OR lower(r.sender_address)=?3)
           AND (?4 IS NULL OR ({valeur},a.folder_id,a.uidvalidity,a.uid,a.part) {avant} (?4,?5,?6,?7,?8))
         ORDER BY {valeur} {sens},a.folder_id {sens},a.uidvalidity {sens},a.uid {sens},a.part {sens}
         LIMIT ?9"
    );
    let depart = apres.cloned();
    let mut lignes = db
        .prepare_cached(&sql)?
        .query_map(
            params![
                compte,
                galerie.famille,
                galerie.expediteur,
                depart.as_ref().map(|c| Value::from(c.valeur.clone())),
                depart.as_ref().map(|c| c.dossier),
                depart.as_ref().map(|c| c.generation),
                depart.as_ref().map(|c| c.uid),
                depart.as_ref().map(|c| c.partie.clone()),
                (taille + 1) as i64
            ],
            |r| {
                let (dossier, generation, uid): (i64, i64, i64) = (r.get(0)?, r.get(1)?, r.get(2)?);
                // Le nom se trie en texte, la date et la taille en nombres.
                let valeur = match galerie.tri {
                    Tri::Nom => Valeur::Texte(r.get(12)?),
                    Tri::Date | Tri::Taille => Valeur::Nombre(r.get(12)?),
                };
                let piece = Piece {
                    message: format!("{dossier}-{generation}-{uid}"),
                    fil: r.get(9)?,
                    partie: r.get(3)?,
                    nom: r.get(4)?,
                    mime: r.get(5)?,
                    famille: r.get(6)?,
                    taille: r.get(7)?,
                    date: r.get(8)?,
                    expediteur: Personne {
                        nom: r.get(10)?,
                        adresse: r.get(11)?,
                    },
                };
                let cle = Cle {
                    valeur,
                    dossier,
                    generation,
                    uid,
                    partie: piece.partie.clone(),
                };
                Ok((piece, cle))
            },
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let suite = if lignes.len() > taille {
        lignes.truncate(taille);
        lignes.last().map(|(_, cle)| cle.clone())
    } else {
        None
    };
    Ok((lignes.into_iter().map(|(piece, _)| piece).collect(), suite))
}

/// Expéditeurs des pièces de la famille choisie, les plus fournis d’abord.
pub(super) fn expediteurs(
    db: &Connection,
    compte: i64,
    famille: Option<&str>,
) -> rusqlite::Result<Vec<Expediteur>> {
    db.prepare_cached(&format!(
        "SELECT lower(r.sender_address),max(r.sender_name),count(*)
         {LISIBLES} AND r.sender_address IS NOT NULL
         GROUP BY lower(r.sender_address)
         ORDER BY count(*) DESC,lower(r.sender_address) LIMIT 100"
    ))?
    .query_map(params![compte, famille], |r| {
        Ok(Expediteur {
            adresse: r.get(0)?,
            nom: r.get(1)?,
            pieces: r.get(2)?,
        })
    })?
    .collect()
}
