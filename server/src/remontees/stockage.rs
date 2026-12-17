//! Remontées retenues par la boîte, et leur sort décidé à la lecture.
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

/// Lettre envoyée dont le fil remonte, ou remontera, sans réponse.
#[derive(Debug, PartialEq, Serialize)]
pub(crate) struct Remontee {
    /// Message-ID de la lettre, qui désigne la remontée.
    pub id: String,
    pub objet: String,
    pub destinataires: Vec<String>,
    pub envoye_le: i64,
    pub remonte_le: i64,
    /// Fil de la lettre, une fois sa copie classée dans Envoyés.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fil: Option<String>,
}

#[derive(Debug, PartialEq, Serialize)]
pub(crate) struct Remontees {
    pub a_venir: Vec<Remontee>,
    pub remontees: Vec<Remontee>,
}

/// Retient la remontée de la lettre que porte cette opération d’envoi, ou l’oublie : un
/// renvoi sans date annule la remontée d’un essai précédent.
pub(crate) fn retenir(
    db: &Connection,
    compte: i64,
    operation: &str,
    date: Option<i64>,
) -> rusqlite::Result<()> {
    let lettre: Option<(String, String)> = db
        .query_row(
            "SELECT o.message_id,o.recipients FROM send_requests r
             JOIN outbox o ON (o.account_id,o.id)=(r.account_id,r.send_id)
             WHERE r.account_id=?1 AND r.operation=?2",
            params![compte, operation],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((message, destinataires)) = lettre else {
        return Ok(());
    };
    match date {
        Some(date) => db.execute(
            "INSERT INTO bubble_ups(account_id,message_id,due_at,recipients) VALUES(?1,?2,?3,?4)
             ON CONFLICT(account_id,message_id)
             DO UPDATE SET due_at=excluded.due_at, surfaced_at=NULL,
                           recipients=excluded.recipients",
            params![compte, message, date, destinataires],
        )?,
        None => db.execute(
            "DELETE FROM bubble_ups WHERE account_id=?1 AND message_id=?2",
            params![compte, message],
        )?,
    };
    Ok(())
}

/// Tranche, puis lit. Une lettre qui n’est pas partie, ou dont le fil a reçu une autre
/// lettre depuis l’envoi, dès sa seconde, ne remonte plus. L’échéance passée, une lettre
/// partie remonte.
pub(crate) fn lister(db: &Connection, compte: i64, maintenant: i64) -> rusqlite::Result<Remontees> {
    db.execute(
        "DELETE FROM bubble_ups WHERE account_id=?1 AND message_id IN (
           SELECT o.message_id FROM outbox o WHERE o.account_id=?1 AND (
             o.state IN ('refuse','annule') OR EXISTS(
               SELECT 1 FROM messages s
               JOIN messages r ON (r.account_id,r.thread_id)=(s.account_id,s.thread_id)
               JOIN folders f ON f.id=r.folder_id
               WHERE s.account_id=o.account_id AND s.message_id=o.message_id
                 AND r.message_id IS NOT o.message_id AND r.received_at>=o.created_at
                 AND f.role IS NOT 'sent')))",
        [compte],
    )?;
    db.execute(
        "UPDATE bubble_ups SET surfaced_at=due_at
         WHERE account_id=?1 AND surfaced_at IS NULL AND due_at<=?2 AND message_id IN (
           SELECT message_id FROM outbox WHERE account_id=?1 AND state IN ('accepte','classe'))",
        params![compte, maintenant],
    )?;
    let mut lecture = db.prepare_cached(
        "SELECT b.message_id,o.subject,b.recipients,o.created_at,b.due_at,b.surfaced_at,
                (SELECT m.thread_id FROM messages m
                 WHERE m.account_id=b.account_id AND m.message_id=b.message_id LIMIT 1)
         FROM bubble_ups b JOIN outbox o ON (o.account_id,o.message_id)=(b.account_id,b.message_id)
         WHERE b.account_id=?1 ORDER BY b.due_at, b.message_id",
    )?;
    let mut remontees = Remontees {
        a_venir: Vec::new(),
        remontees: Vec::new(),
    };
    let lignes = lecture.query_map([compte], |r| {
        let destinataires: String = r.get(2)?;
        let remontee = Remontee {
            id: r.get(0)?,
            objet: r.get(1)?,
            // La file d’envoi garde les adresses en liste JSON.
            destinataires: serde_json::from_str(&destinataires).unwrap_or_default(),
            envoye_le: r.get(3)?,
            remonte_le: r.get(4)?,
            fil: r.get(6)?,
        };
        Ok((remontee, r.get::<_, Option<i64>>(5)?.is_some()))
    })?;
    for ligne in lignes {
        let (remontee, remontee_faite) = ligne?;
        if remontee_faite {
            remontees.remontees.push(remontee);
        } else {
            remontees.a_venir.push(remontee);
        }
    }
    Ok(remontees)
}

/// Annule une remontée à venir, ou retire une remontée faite.
pub(crate) fn retirer(db: &Connection, compte: i64, id: &str) -> rusqlite::Result<()> {
    db.execute(
        "DELETE FROM bubble_ups WHERE account_id=?1 AND message_id=?2",
        params![compte, id],
    )?;
    Ok(())
}
