//! Projection d’un déplacement : dossier d’arrivée, trace de l’envoi et sort de chaque lettre.

use rusqlite::{Connection, OptionalExtension, Row, params};

use super::stockage::{Action, Depot, Issue, Lot};
use crate::{Error, db::Database};

/// Dossier qui reçoit les lettres d’un déplacement.
pub(crate) struct Arrivee {
    dossier: i64,
    pub generation: u32,
    pub chemin: String,
}

impl Arrivee {
    pub(super) fn lire(ligne: &Row<'_>) -> rusqlite::Result<Option<Self>> {
        let Some(dossier) = ligne.get("arrivee")? else {
            return Ok(None);
        };
        Ok(Some(Self {
            dossier,
            generation: ligne.get("generation_arrivee")?,
            chemin: ligne.get("chemin_arrivee")?,
        }))
    }
}

/// Dossier d’archives du compte : celui que l’utilisateur a choisi, sinon celui du rôle découvert.
pub(super) fn archives(db: &Connection, compte: i64) -> rusqlite::Result<Option<i64>> {
    let dossier = db
        .query_row(
            "SELECT folder_id FROM archive_folders WHERE account_id=?1",
            [compte],
            |r| r.get(0),
        )
        .optional()?;
    Ok(dossier.flatten())
}

/// Premier dossier que la messagerie annonce avec ce rôle pour le compte.
pub(super) fn role(db: &Connection, compte: i64, role: &str) -> rusqlite::Result<Option<i64>> {
    db.query_row(
        "SELECT id FROM folders WHERE account_id=?1 AND role=?2
         ORDER BY remote_path LIMIT 1",
        params![compte, role],
        |r| r.get(0),
    )
    .optional()
}

/// Rend le dossier s’il appartient au compte et peut recevoir du courrier.
pub(super) fn ouvrable(
    db: &Connection,
    compte: i64,
    dossier: i64,
) -> rusqlite::Result<Option<i64>> {
    db.query_row(
        "SELECT id FROM folders WHERE (account_id,id)=(?1,?2) AND uidvalidity IS NOT NULL",
        [compte, dossier],
        |r| r.get(0),
    )
    .optional()
}

/// Note que la commande de copie ou de déplacement part pour ces lettres. Après une
/// coupure, celles qui ont quitté leur dossier auront été déplacées par cette commande ;
/// celles qui y restent ont pu être copiées au-delà du prochain UID noté à la première.
pub(crate) fn tenter(db: &Database, lot: &Lot, uids: &[u32]) -> Result<(), Error> {
    let arrivee = match &lot.action {
        Action::Deplacement(Some(arrivee)) | Action::Copie(Some(arrivee)) => Some(arrivee.dossier),
        _ => None,
    };
    db.writer()?.execute(
        "UPDATE operation_messages SET attempted=1,
             arrival_uidnext=coalesce(arrival_uidnext,(SELECT uidnext FROM folders WHERE id=?5))
         WHERE operation=?1 AND (folder_id,uidvalidity)=(?2,?3)
           AND uid IN (SELECT value FROM json_each(?4))",
        params![
            lot.seq,
            lot.dossier,
            lot.generation,
            serde_json::to_string(uids)?,
            arrivee
        ],
    )?;
    Ok(())
}

/// Lettre encore dans son dossier alors qu’une commande est déjà partie pour elle.
pub(crate) struct Tentee {
    pub uid: u32,
    pub message_id: Option<String>,
    /// Prochain UID connu du dossier d’arrivée lors de la première commande.
    pub depuis: u32,
}

/// Parmi ces lettres, celles dont une commande de copie ou de déplacement est déjà partie.
pub(crate) fn tentees(
    db: &Database,
    compte: i64,
    lot: &Lot,
    uids: &[u32],
) -> Result<Vec<Tentee>, Error> {
    let reader = db.reader()?;
    let mut requete = reader.prepare_cached(
        "SELECT DISTINCT o.uid, m.message_id, coalesce(o.arrival_uidnext, 1)
         FROM operation_messages o
         LEFT JOIN messages m
             ON (m.account_id,m.folder_id,m.uidvalidity,m.uid)=(?1,o.folder_id,o.uidvalidity,o.uid)
         WHERE o.operation=?2 AND (o.folder_id,o.uidvalidity)=(?3,?4) AND o.attempted
           AND o.uid IN (SELECT value FROM json_each(?5))
         ORDER BY o.uid",
    )?;
    let tentees = requete
        .query_map(
            params![
                compte,
                lot.seq,
                lot.dossier,
                lot.generation,
                serde_json::to_string(uids)?
            ],
            |r| {
                Ok(Tentee {
                    uid: r.get(0)?,
                    message_id: r.get(1)?,
                    depuis: r.get(2)?,
                })
            },
        )?
        .collect::<rusqlite::Result<_>>()?;
    Ok(tentees)
}

/// Range la lettre selon son sort : rendue à ses listes après un refus, rattachée
/// à son dossier d’arrivée quand son nouvel UID est connu, retirée sinon.
pub(super) fn ranger(
    tx: &Connection,
    compte: i64,
    lot: &Lot,
    uid: u32,
    issue: Issue,
    arrivee: Option<&Arrivee>,
    depot: &Depot,
) -> rusqlite::Result<()> {
    let lettre = params![compte, lot.dossier, lot.generation, uid];
    if let Issue::Refuse = issue {
        tx.execute(
            "UPDATE messages SET moving=0
             WHERE (account_id,folder_id,uidvalidity,uid)=(?1,?2,?3,?4)",
            lettre,
        )?;
        return Ok(());
    }
    if let Some(arrivee) = arrivee
        && let Some(nouveau) = depot.rattachement(uid, arrivee.generation)
    {
        // Le rendu gardé en cache porte l’ancienne clé de la lettre.
        tx.execute(
            "DELETE FROM message_bodies
             WHERE (account_id,folder_id,uidvalidity,uid)=(?1,?2,?3,?4)",
            lettre,
        )?;
        // Replacée dans la boîte de réception, la lettre s’y lit sans repasser par le tri.
        // Partie vers la Corbeille ou les Indésirables, elle retient d’où elle vient.
        tx.execute(
            "UPDATE OR IGNORE messages SET folder_id=?5,uidvalidity=?6,uid=?7,moving=0,
                 placed=(SELECT role IS 'inbox' FROM folders WHERE id=?5),
                 origin_folder=(SELECT ?2 FROM folders WHERE id=?5 AND role IN ('trash','junk'))
             WHERE (account_id,folder_id,uidvalidity,uid)=(?1,?2,?3,?4)",
            params![
                compte,
                lot.dossier,
                lot.generation,
                uid,
                arrivee.dossier,
                arrivee.generation,
                nouveau
            ],
        )?;
    }
    // Sans nouvel UID, la lettre reviendra avec l’import de son dossier d’arrivée.
    // Déjà connue à l’arrivée, elle n’a plus besoin de sa ligne de départ.
    tx.execute(
        "DELETE FROM messages WHERE (account_id,folder_id,uidvalidity,uid)=(?1,?2,?3,?4)",
        lettre,
    )?;
    Ok(())
}

/// Ajoute au dossier d’arrivée la copie d’une lettre, quand son UID y est connu.
/// Sans lui, la copie apparaîtra avec l’import de ce dossier.
pub(super) fn dupliquer(
    tx: &Connection,
    compte: i64,
    lot: &Lot,
    uid: u32,
    arrivee: Option<&Arrivee>,
    depot: &Depot,
) -> rusqlite::Result<()> {
    let Some(arrivee) = arrivee else {
        return Ok(());
    };
    let Some(nouveau) = depot.rattachement(uid, arrivee.generation) else {
        return Ok(());
    };
    tx.execute(
        "INSERT INTO messages(account_id,folder_id,uidvalidity,uid,message_id,sender_address,
             sender_name,recipients,subject,sent_at,received_at,flags,size,has_attachments,
             snippet,thread_id,attachment_names,placed)
         SELECT account_id,?5,?6,?7,message_id,sender_address,sender_name,recipients,subject,
                sent_at,received_at,flags,size,has_attachments,snippet,thread_id,attachment_names,
                (SELECT role IS 'inbox' FROM folders WHERE id=?5)
         FROM messages WHERE (account_id,folder_id,uidvalidity,uid)=(?1,?2,?3,?4)
         ON CONFLICT(account_id,folder_id,uidvalidity,uid) DO NOTHING",
        params![
            compte,
            lot.dossier,
            lot.generation,
            uid,
            arrivee.dossier,
            arrivee.generation,
            nouveau
        ],
    )?;
    // La copie garde les pièces de l’original dans la galerie.
    tx.execute(
        "INSERT INTO message_attachments(account_id,folder_id,uidvalidity,uid,part,name,mime,family,size)
         SELECT account_id,?5,?6,?7,part,name,mime,family,size FROM message_attachments
         WHERE (account_id,folder_id,uidvalidity,uid)=(?1,?2,?3,?4)
         ON CONFLICT DO NOTHING",
        params![
            compte,
            lot.dossier,
            lot.generation,
            uid,
            arrivee.dossier,
            arrivee.generation,
            nouveau
        ],
    )?;
    Ok(())
}
