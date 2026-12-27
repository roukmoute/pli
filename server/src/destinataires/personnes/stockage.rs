use super::{Destination, Edition, Livraison, Profil};
use crate::Error;
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};

fn origine(db: &Connection, compte: i64, adresse: &str) -> rusqlite::Result<String> {
    db.query_row("SELECT coalesce((SELECT owner FROM person_addresses WHERE account_id=?1 AND address=?2),?2)",
        params![compte,adresse],|r|r.get(0))
}

pub(super) fn lire(db: &Connection, compte: i64, adresse: &str) -> Result<Value, Error> {
    let cle = origine(db, compte, adresse)?;
    let (version, profil) = db
        .query_row(
            "SELECT version,card FROM person_cards WHERE account_id=?1 AND owner=?2",
            params![compte, cle],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)),
        )
        .optional()?
        .map_or_else(
            || {
                Ok((
                    0,
                    Profil {
                        principal: cle.clone(),
                        ..Profil::default()
                    },
                ))
            },
            |(v, s)| serde_json::from_str(&s).map(|p| (v, p)),
        )?;
    let decision = db
        .query_row(
            "SELECT state,destination,revision FROM sender_decisions
         WHERE account_id=?1 AND address=?2",
            params![compte, adresse],
            |r| {
                Ok(json!({
                    "etat":r.get::<_,String>(0)?,
                    "destination":r.get::<_,String>(1)?,
                    "revision":r.get::<_,i64>(2)?
                }))
            },
        )
        .optional()?;
    let jours = db
        .query_row(
            "SELECT days FROM recycling_rules
         WHERE account_id=?1 AND kind='adresse' AND target=lower(?2)",
            params![compte, adresse],
            |r| r.get::<_, i64>(0),
        )
        .optional()?;
    let etiquettes = db
        .prepare_cached(
            "SELECT DISTINCT label FROM person_cards
         WHERE account_id=?1 AND label IS NOT NULL ORDER BY label COLLATE NOCASE",
        )?
        .query_map([compte], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let nom = db
        .query_row(
            "SELECT m.sender_name FROM person_mail p
            CROSS JOIN readable_messages m USING(account_id,folder_id,uidvalidity,uid)
            WHERE p.account_id=?1 AND p.address=?2 AND p.author=1
              AND m.sender_name IS NOT NULL ORDER BY m.received_at DESC LIMIT 1",
            params![compte, adresse],
            |r| r.get::<_, String>(0),
        )
        .optional()?;
    Ok(json!({
        "compte":compte,"adresse":adresse,"origine":cle,"nom":nom,
        "version":version,"profil":profil,"decision":decision,
        "jours":jours,"etiquettes":etiquettes
    }))
}

// Une note ou une photo ne change pas les lignes des listes. Comparer les
// seules préférences visibles, alias compris, avant de réveiller les vues.
fn projection(db: &Connection, compte: i64, cle: &str) -> rusqlite::Result<Vec<(String, String)>> {
    db.prepare_cached(
        "SELECT address,json_array(name,label,bundled,notify) FROM person_settings
         WHERE account_id=?1 AND owner=?2
           AND (name IS NOT NULL OR label IS NOT NULL OR bundled OR notify)
         ORDER BY address",
    )?
    .query_map(params![compte, cle], |r| Ok((r.get(0)?, r.get(1)?)))?
    .collect()
}

pub(super) fn sauver(
    db: &mut Connection,
    compte: i64,
    cmd: Edition,
) -> Result<Option<Value>, Error> {
    let tx = db.transaction()?;
    let cle = origine(&tx, compte, &cmd.adresse)?;
    let avant = projection(&tx, compte, &cle)?;
    let version: i64 = tx.query_row(
        "SELECT coalesce((SELECT version FROM person_cards WHERE account_id=?1 AND owner=?2),0)",
        params![compte, cle],
        |r| r.get(0),
    )?;
    if cmd.version != version {
        return Ok(None);
    }
    let carte = serde_json::to_string(&cmd.profil)?;
    tx.execute(
        "INSERT INTO person_cards(account_id,owner,card) VALUES(?1,?2,?3)
        ON CONFLICT(account_id,owner) DO UPDATE SET version=version+1,card=excluded.card",
        params![compte, cle, carte],
    )?;
    tx.execute(
        "DELETE FROM person_addresses WHERE account_id=?1 AND owner=?2",
        params![compte, cle],
    )?;
    for a in [&cle, &cmd.profil.principal, &cmd.profil.autre] {
        if a.is_empty() {
            continue;
        }
        let n = tx.execute(
            "INSERT INTO person_addresses VALUES(?1,?2,?3)
            ON CONFLICT(account_id,address) DO UPDATE SET owner=excluded.owner
            WHERE owner=excluded.owner",
            params![compte, a, cle],
        )?;
        if n == 0 {
            return Ok(None);
        }
    }
    let apres = projection(&tx, compte, &cle)?;
    if avant != apres {
        let cibles = avant.iter().chain(&apres).map(|e| &e.0).collect::<Vec<_>>();
        tx.execute(
            "INSERT INTO list_refresh SELECT DISTINCT m.account_id,m.thread_id FROM person_mail p
            JOIN messages m USING(account_id,folder_id,uidvalidity,uid)
            WHERE p.account_id=?1 AND p.author=1 AND p.address IN (SELECT value FROM json_each(?2))",
            params![compte,serde_json::to_string(&cibles)?],
        )?;
    }
    let selection = if origine(&tx, compte, &cmd.adresse)? == cle {
        &cmd.adresse
    } else {
        &cle
    };
    let resultat = lire(&tx, compte, selection)?;
    tx.commit()?;
    Ok(Some(resultat))
}

// Les décisions actives sont les mêmes que dans le tri. Un expéditeur issu
// de l'ancien courrier peut ne pas avoir encore de ligne dans sender_decisions.
pub(super) fn trier(
    db: &mut Connection,
    compte: i64,
    cmd: Livraison,
) -> Result<Option<Value>, Error> {
    let tx = db.transaction()?;
    let (etat, destination) = match cmd.destination {
        Destination::Reception => ("accepte", "reception"),
        Destination::Flux => ("accepte", "flux"),
        Destination::Justificatifs => ("accepte", "justificatifs"),
        Destination::Refus => ("refuse", "reception"),
    };
    let n = if cmd.revision == 0 {
        tx.execute(
            "INSERT INTO sender_decisions(account_id,address,state,destination,decided_at)
            VALUES(?1,?2,?3,?4,unixepoch()) ON CONFLICT DO NOTHING",
            params![compte, cmd.adresse, etat, destination],
        )?
    } else {
        tx.execute(
            "UPDATE sender_decisions
             SET state=?3,destination=?4,revision=revision+1,decided_at=unixepoch()
             WHERE account_id=?1 AND address=?2 AND revision=?5",
            params![compte, cmd.adresse, etat, destination, cmd.revision],
        )?
    };
    if n == 0 {
        return Ok(None);
    }
    let resultat = lire(&tx, compte, &cmd.adresse)?;
    tx.commit()?;
    Ok(Some(resultat))
}
