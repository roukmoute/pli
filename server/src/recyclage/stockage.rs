//! Règles du recyclage d’une boîte et choix des fils qu’elles recyclent.

use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Périodes proposées, en jours : 30 jours, 90 jours ou 2 ans.
pub(crate) const PERIODES: [u16; 3] = [30, 90, 730];
/// Correspondants fréquents proposés sur la page de réglage.
const SUGGESTIONS: i64 = 8;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Genre {
    Flux,
    Adresse,
    Domaine,
}

impl Genre {
    fn nom(self) -> &'static str {
        match self {
            Self::Flux => "flux",
            Self::Adresse => "adresse",
            Self::Domaine => "domaine",
        }
    }
}

/// Règle d’une adresse ou d’un domaine.
#[derive(Debug, PartialEq, Serialize)]
pub(crate) struct Regle {
    pub genre: Genre,
    pub cible: String,
    pub jours: u16,
}

/// Réglages de la page : le Flux, les adresses et domaines réglés, et des suggestions.
#[derive(Debug, PartialEq, Serialize)]
pub(crate) struct Etat {
    pub flux: Option<u16>,
    pub regles: Vec<Regle>,
    pub suggestions: Vec<String>,
    /// Noms affichés à côté des adresses suggérées quand leurs auteurs les ont fournis.
    pub noms: BTreeMap<String, String>,
    pub presentation_lue: bool,
}

pub(crate) fn lire(db: &Connection, compte: i64) -> rusqlite::Result<Etat> {
    let mut regles = Vec::new();
    let mut flux = None;
    let mut lecture = db.prepare_cached(
        "SELECT kind,target,days FROM recycling_rules WHERE account_id=?1 ORDER BY kind,target",
    )?;
    let mut lignes = lecture.query([compte])?;
    while let Some(ligne) = lignes.next()? {
        let genre: String = ligne.get(0)?;
        let jours: u16 = ligne.get(2)?;
        match genre.as_str() {
            "flux" => flux = Some(jours),
            "adresse" => regles.push(Regle {
                genre: Genre::Adresse,
                cible: ligne.get(1)?,
                jours,
            }),
            _ => regles.push(Regle {
                genre: Genre::Domaine,
                cible: ligne.get(1)?,
                jours,
            }),
        }
    }
    let correspondants = suggestions(db, compte)?;
    Ok(Etat {
        flux,
        regles,
        suggestions: correspondants.iter().map(|(adresse, _)| adresse.clone()).collect(),
        noms: correspondants.into_iter().filter_map(|(adresse, nom)| nom.map(|n| (adresse, n))).collect(),
        presentation_lue: db.query_row(
            "SELECT EXISTS(SELECT 1 FROM recycling_presentations WHERE account_id=?1 AND read_at IS NOT NULL)",
            [compte],
            |r| r.get(0),
        )?,
    })
}

// Les expéditeurs dont la boîte reçoit le plus de lettres, sans les adresses déjà réglées.
fn suggestions(db: &Connection, compte: i64) -> rusqlite::Result<Vec<(String, Option<String>)>> {
    // Avec un seul max(), SQLite prend le nom sur la ligne de la dernière lettre reçue.
    db.prepare_cached(
        "SELECT lower(m.sender_address) AS adresse, nullif(trim(m.sender_name), ''), max(m.received_at)
         FROM messages m
         JOIN folders f ON (f.account_id,f.id)=(m.account_id,m.folder_id)
         WHERE m.account_id=?1 AND m.sender_address LIKE '%_@_%'
           AND f.role IS NOT 'sent' AND f.role IS NOT 'trash' AND f.role IS NOT 'junk'
           AND lower(m.sender_address)<>(SELECT lower(address) FROM accounts WHERE id=?1)
           AND NOT EXISTS(SELECT 1 FROM recycling_rules r WHERE r.account_id=?1
                          AND r.kind='adresse' AND r.target=lower(m.sender_address))
         GROUP BY adresse ORDER BY count(*) DESC, adresse LIMIT ?2",
    )?
    .query_map(params![compte, SUGGESTIONS], |r| Ok((r.get(0)?, r.get(1)?)))?
    .collect()
}

/// Règle le recyclage d’une cible ; sans période, elle n’est plus recyclée.
pub(crate) fn regler(
    db: &Connection,
    compte: i64,
    genre: Genre,
    cible: &str,
    jours: Option<u16>,
) -> rusqlite::Result<()> {
    match jours {
        Some(jours) => db.execute(
            "INSERT INTO recycling_rules VALUES(?1,?2,?3,?4)
             ON CONFLICT(account_id,kind,target) DO UPDATE SET days=excluded.days",
            params![compte, genre.nom(), cible, jours],
        )?,
        None => db.execute(
            "DELETE FROM recycling_rules WHERE (account_id,kind,target)=(?1,?2,?3)",
            params![compte, genre.nom(), cible],
        )?,
    };
    Ok(())
}

/// Exclut un fil du recyclage, ou l’y rend.
pub(crate) fn exclure(
    db: &Connection,
    compte: i64,
    fil: &str,
    exclu: bool,
) -> rusqlite::Result<()> {
    if exclu {
        db.execute(
            "INSERT OR IGNORE INTO recycling_exclusions VALUES(?1,?2)",
            params![compte, fil],
        )?;
    } else {
        db.execute(
            "DELETE FROM recycling_exclusions WHERE (account_id,thread_id)=(?1,?2)",
            params![compte, fil],
        )?;
    }
    Ok(())
}

/// Vrai quand le fil est exclu du recyclage.
pub(crate) fn exclu(db: &Connection, compte: i64, fil: &str) -> rusqlite::Result<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM recycling_exclusions WHERE (account_id,thread_id)=(?1,?2))",
        params![compte, fil],
        |r| r.get(0),
    )
}

pub(crate) fn lire_presentation(
    db: &Connection,
    compte: i64,
    maintenant: i64,
) -> rusqlite::Result<()> {
    db.execute(
        "UPDATE recycling_presentations SET read_at=?2 WHERE account_id=?1 AND read_at IS NULL",
        params![compte, maintenant],
    )?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum ActionLettre {
    Retirer,
    Remettre,
    NonLue,
}

pub(super) fn classer_presentation(
    db: &Connection,
    compte: i64,
    action: ActionLettre,
) -> rusqlite::Result<i64> {
    let requete = match action {
        ActionLettre::Retirer => {
            "UPDATE recycling_presentations SET dismissed=1 WHERE account_id=?1 RETURNING received_at"
        }
        ActionLettre::Remettre => {
            "UPDATE recycling_presentations SET dismissed=0 WHERE account_id=?1 RETURNING received_at"
        }
        ActionLettre::NonLue => {
            "UPDATE recycling_presentations SET read_at=NULL, dismissed=0 WHERE account_id=?1 RETURNING received_at"
        }
    };
    db.query_row(requete, [compte], |r| r.get(0))
}

/// Boîtes qui ont au moins une règle de recyclage.
pub(crate) fn comptes(db: &Connection) -> rusqlite::Result<Vec<i64>> {
    db.prepare_cached("SELECT DISTINCT account_id FROM recycling_rules ORDER BY account_id")?
        .query_map([], |r| r.get(0))?
        .collect()
}

/// Fils à recycler, avec la liste où ils se lisent. L’horloge d’un fil part de sa lettre la
/// plus récente, réponses comprises ; le Flux, l’adresse ou le domaine d’un expéditeur du
/// fil donnent sa période, la plus longue l’emportant. Un fil exclu reste.
pub(crate) fn a_recycler(
    db: &Connection,
    compte: i64,
    maintenant: i64,
) -> rusqlite::Result<Vec<(String, String)>> {
    db.prepare_cached(
        "SELECT t.scope,t.item FROM list_threads t
         WHERE t.account_id=?1 AND t.scope IN ('reception','flux','justificatifs')
           AND NOT EXISTS(SELECT 1 FROM recycling_exclusions e
                          WHERE (e.account_id,e.thread_id)=(t.account_id,t.item))
           AND t.received_at < ?2 - 86400 * (
               SELECT max(r.days) FROM recycling_rules r
               WHERE r.account_id=t.account_id AND (
                   (r.kind='flux' AND t.scope='flux')
                   OR EXISTS(SELECT 1 FROM messages m
                             WHERE (m.account_id,m.thread_id)=(t.account_id,t.item)
                               AND ((r.kind='adresse' AND lower(m.sender_address)=r.target)
                                 OR (r.kind='domaine' AND lower(substr(m.sender_address,
                                       instr(m.sender_address,'@')+1))=r.target)))))
         ORDER BY t.scope,t.item",
    )?
    .query_map(params![compte, maintenant], |r| Ok((r.get(0)?, r.get(1)?)))?
    .collect()
}
