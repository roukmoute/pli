//! Droits d’une session sur les boîtes locales et retrait sans opération IMAP.
use super::{secret::Token, store};
use crate::{Error, db::Database};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

pub(super) fn proprietaire(db: &Connection, token: &Token) -> rusqlite::Result<Option<i64>> {
    db.query_row(
        "SELECT user_id FROM session_mailboxes WHERE token_hash=?1 AND manage LIMIT 1",
        [token.hash().as_ref()],
        |r| r.get(0),
    )
    .optional()
}

pub(super) fn rattacher_independante(
    db: &Connection,
    id: i64,
    ancien: i64,
    nouveau: i64,
) -> rusqlite::Result<bool> {
    let change = db.execute(
        "UPDATE accounts SET user_id=?1 WHERE id=?2
        AND NOT EXISTS(SELECT 1 FROM accounts WHERE user_id=?3 AND id<>?2)
        AND NOT EXISTS(SELECT 1 FROM personal_mailboxes WHERE account_id=?2)
        AND NOT EXISTS(SELECT 1 FROM installation WHERE owner_id=?3)",
        params![nouveau, id, ancien],
    )?;
    if change == 0 {
        return Ok(false);
    }
    db.execute("DELETE FROM mailbox_owners WHERE user_id=?1", [ancien])?;
    db.execute(
        "UPDATE session_selection SET manage=0 WHERE token_hash IN
        (SELECT token_hash FROM sessions WHERE account_id=?1)",
        [id],
    )?;
    db.execute("DELETE FROM users WHERE id=?1", [ancien])?;
    Ok(true)
}

#[derive(Serialize)]
pub(super) struct Boite {
    id: i64,
    adresse: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    nom: Option<String>,
    /// Le nom d’affichage de l’identité peut différer de l’étiquette choisie.
    #[serde(skip_serializing_if = "Option::is_none")]
    libelle: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    couleur: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    absence: Option<Periode>,
    /// La messagerie refuse le secret enregistré : la boîte attend une nouvelle preuve.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    a_reconnecter: bool,
}
#[derive(Serialize)]
struct Periode {
    debut: Option<i64>,
    fin: Option<i64>,
}
#[derive(Serialize)]
pub(super) struct Liste {
    boites: Vec<Boite>,
    gestion: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    administrateur: bool,
}

pub(super) fn liste(db: &Connection, token: &Token) -> rusqlite::Result<Option<Liste>> {
    let mut stmt = db.prepare(
        "SELECT s.id,s.address,s.manage,
            s.manage AND EXISTS(SELECT 1 FROM installation WHERE owner_id=s.user_id),
            EXISTS(SELECT 1 FROM mailbox_secret_refusals r WHERE r.account_id=s.id),
            coalesce(nullif(trim(i.display_name),''),e.name),e.color, s.id IS a.account_id, a.starts_at, a.ends_at,e.name
        FROM session_mailboxes s
        LEFT JOIN identities i ON i.account_id=s.id AND i.is_default
        LEFT JOIN mailbox_labels e ON e.account_id=s.id
        LEFT JOIN away_settings a ON a.account_id=s.id AND a.enabled
        WHERE s.token_hash=?1 ORDER BY s.id<>s.primary_id,s.address,s.id",
    )?;
    let mut result = None;
    for ligne in stmt.query_map([token.hash().as_ref()], |r| {
        Ok((
            Boite {
                id: r.get(0)?,
                adresse: r.get(1)?,
                a_reconnecter: r.get(4)?,
                nom: r.get(5)?,
                libelle: r.get(10)?,
                couleur: r.get(6)?,
                absence: r.get::<_, bool>(7)?.then_some(Periode {
                    debut: r.get(8)?,
                    fin: r.get(9)?,
                }),
            },
            r.get(2)?,
            r.get(3)?,
        ))
    })? {
        let (boite, gestion, administrateur) = ligne?;
        let liste = result.get_or_insert_with(|| Liste {
            boites: Vec::new(),
            gestion,
            administrateur,
        });
        liste.boites.push(boite);
    }
    Ok(result)
}

pub(super) fn choisir(
    db: &mut Connection,
    token: &Token,
    id: i64,
) -> rusqlite::Result<Option<store::CompteAuthentifie>> {
    let tx = db.transaction()?;
    let compte = store::current(&tx, token, Some(id))?
        .map(|c| c.avec_bienvenue(&tx))
        .transpose()?;
    if compte.is_some() {
        tx.execute(
            "UPDATE session_selection SET active_id=?2 WHERE token_hash=?1",
            params![token.hash().as_ref(), id],
        )?;
    }
    tx.commit()?;
    Ok(compte)
}

pub(super) enum Retrait {
    Interdit,
    Termine(Option<store::CompteAuthentifie>),
}
pub(super) fn retirer(db: &mut Connection, token: &Token, id: i64) -> rusqlite::Result<Retrait> {
    let tx = db.transaction()?;
    let Some((user, principale)) = tx
        .query_row(
            "SELECT user_id,primary_id FROM session_mailboxes
        WHERE token_hash=?1 AND id=?2 AND manage",
            params![token.hash().as_ref(), id],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)),
        )
        .optional()?
    else {
        return Ok(Retrait::Interdit);
    };
    let suivante: Option<i64> = tx
        .query_row(
            "SELECT id FROM accounts WHERE user_id=?1 AND id<>?2
        ORDER BY id<>?3,id LIMIT 1",
            params![user, id, principale],
            |r| r.get(0),
        )
        .optional()?;
    if suivante.is_none()
        && tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM installation WHERE invitations_only AND owner_id=?1)",
            [user],
            |r| r.get::<_, bool>(0),
        )?
    {
        return Ok(Retrait::Interdit);
    }
    if principale == id
        && let Some(prochaine) = suivante
    {
        tx.execute(
            "UPDATE mailbox_owners SET primary_id=?2 WHERE user_id=?1",
            params![user, prochaine],
        )?;
        tx.execute(
            "UPDATE sessions SET account_id=?2 WHERE token_hash=?1",
            params![token.hash().as_ref(), prochaine],
        )?;
    }
    // Les triggers de vues peuvent encore écrire des révisions pendant la purge.
    // Supprimer les sources d’index alors que le compte existe respecte leurs clés étrangères.
    for table in [
        "account_revisions",
        "messages",
        "folders",
        "inbox_markers",
        "sender_decisions",
    ] {
        tx.execute(&format!("DELETE FROM {table} WHERE account_id=?1"), [id])?;
    }
    tx.execute("INSERT INTO removed_mailbox_files VALUES(?1)", [id])?;
    tx.execute("DELETE FROM accounts WHERE id=?1", [id])?;
    if suivante.is_none() {
        tx.execute("DELETE FROM users WHERE id=?1", [user])?;
    }
    let compte = store::current(&tx, token, None)?
        .map(|c| c.avec_bienvenue(&tx))
        .transpose()?;
    tx.commit()?;
    Ok(Retrait::Termine(compte))
}

fn purger_fichiers(db: &Database) -> Result<(), Error> {
    let ids = db
        .reader()?
        .prepare("SELECT account_id FROM removed_mailbox_files")?
        .query_map([], |r| r.get::<_, i64>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    // Les identifiants retirés ne sont jamais réattribués. Le disque peut être
    // lent sans retenir le verrou des écritures des autres boîtes.
    let mut erreur = None;
    for id in ids {
        match std::fs::remove_dir_all(db.fichiers().join(id.to_string())) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => {
                erreur = Some(e);
                continue;
            }
        }
        db.writer()?.execute(
            "DELETE FROM removed_mailbox_files WHERE account_id=?1",
            [id],
        )?;
    }
    match erreur {
        Some(e) => Err(e.into()),
        None => Ok(()),
    }
}

/// Le retrait est déjà validé en base. Une panne disque conserve le reçu à
/// reprendre et ne rend pas indisponibles les autres boîtes.
pub(crate) fn reprendre_purge(db: &std::sync::Arc<Database>) {
    if purger_fichiers(db).is_ok() {
        return;
    }
    tracing::warn!("Le nettoyage des fichiers des boîtes retirées sera repris");
    let faible = std::sync::Arc::downgrade(db);
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(30)).await;
            let Some(db) = faible.upgrade() else { return };
            if matches!(
                tokio::task::spawn_blocking(move || purger_fichiers(&db)).await,
                Ok(Ok(()))
            ) {
                return;
            }
        }
    });
}
