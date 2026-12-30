use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use super::{bienvenue, secret::Token};
use crate::{Error, admin};

#[derive(Serialize)]
pub(crate) struct CompteAuthentifie {
    pub account_id: i64,
    pub address: String,
    pub expires_at: i64,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub plusieurs_boites: bool,
    #[serde(skip)]
    utilisateur: i64,
    #[serde(skip)]
    revision_tri: i64,
    /// Boîtes de la session dont la messagerie refuse le secret enregistré, pour la seule
    /// lecture de la session.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub a_reconnecter: Vec<BoiteAReconnecter>,
    /// La boîte n’a pas encore lu la lettre d’accueil du recyclage.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub recyclage_a_presenter: bool,
    /// La date de la lettre de Pli, tant qu’elle figure dans la Réception.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recyclage_recu_le: Option<i64>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(super) bienvenue: Vec<bienvenue::Lettre>,
}

#[derive(Debug, PartialEq, Serialize)]
pub(crate) struct BoiteAReconnecter {
    pub id: i64,
    pub adresse: String,
}

/// Les boîtes de la session à reconnecter : la messagerie a refusé leur secret enregistré.
pub(super) fn a_reconnecter(
    db: &Connection,
    token: &Token,
) -> rusqlite::Result<Vec<BoiteAReconnecter>> {
    let mut requete = db.prepare(
        "SELECT s.id, s.address FROM session_mailboxes s
         JOIN mailbox_secret_refusals r ON r.account_id = s.id
         WHERE s.token_hash = ?1 ORDER BY s.address, s.id",
    )?;
    requete
        .query_map([token.hash().as_ref()], |r| {
            Ok(BoiteAReconnecter {
                id: r.get(0)?,
                adresse: r.get(1)?,
            })
        })?
        .collect()
}

impl CompteAuthentifie {
    // Seulement pour les réponses de session, pas sur le chemin de chaque requête.
    pub(super) fn avec_bienvenue(mut self, db: &Connection) -> rusqlite::Result<Self> {
        self.bienvenue = bienvenue::lettres(db, self.account_id)?;
        Ok(self)
    }

    pub(crate) fn contexte_cache(&self) -> String {
        format!(
            "{}.{}.{}.{}",
            self.utilisateur, self.account_id, self.revision_tri, self.expires_at
        )
    }
}

pub(super) struct Mailbox {
    pub address: String,
    pub domain: String,
}

impl Mailbox {
    pub fn parse(input: &str) -> Option<Self> {
        let (local, domain) = input.trim().split_once('@')?;
        if local.is_empty()
            || domain.is_empty()
            || domain.contains('@')
            || input
                .trim()
                .chars()
                .any(|c| c.is_control() || c.is_whitespace())
        {
            return None;
        }
        let domain = domain.to_ascii_lowercase();
        Some(Self {
            address: format!("{local}@{domain}"),
            domain,
        })
    }
}

pub(super) fn attacher(
    conn: &mut Connection,
    mailbox: &Mailbox,
    server: &admin::Server,
    encrypted: &[u8],
    gerant: Option<&Token>,
) -> Result<Option<(i64, bool)>, Error> {
    let tx = conn.transaction()?;
    if admin::for_mailbox(&tx, &mailbox.address, &mailbox.domain)?.as_ref() != Some(server) {
        return Err("Le profil a changé pendant la connexion.".into());
    }
    let utilisateur = match gerant {
        Some(token) => {
            let Some(id) = super::comptes::proprietaire(&tx, token)? else {
                return Ok(None);
            };
            Some(id)
        }
        None => None,
    };
    let existant: Option<(i64, i64)> = tx
        .query_row(
            "SELECT id,user_id FROM accounts WHERE server_profile_id=?1 AND address=?2",
            params![server.id, mailbox.address],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let id = if let Some((id, ancien)) = existant {
        if let Some(nouveau) = utilisateur
            && nouveau != ancien
            && !super::comptes::rattacher_independante(&tx, id, ancien, nouveau)?
        {
            return Ok(None);
        }
        tx.execute(
            "UPDATE accounts SET encrypted_secret=?2 WHERE id=?1",
            params![id, encrypted],
        )?;
        // Le secret vient d’être prouvé : la boîte n’est plus à reconnecter.
        tx.execute(
            "DELETE FROM mailbox_secret_refusals WHERE account_id=?1",
            [id],
        )?;
        id
    } else {
        if utilisateur.is_none() && super::installation::sur_invitation(&tx)? {
            return Ok(None);
        }
        nouvelle(&tx, mailbox, server, encrypted, utilisateur)?
    };
    let repere = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM inbox_markers WHERE account_id=?1)",
        [id],
        |r| r.get(0),
    )?;
    tx.commit()?;
    Ok(Some((id, repere)))
}

pub(super) fn nouvelle(
    tx: &Connection,
    mailbox: &Mailbox,
    server: &admin::Server,
    encrypted: &[u8],
    utilisateur: Option<i64>,
) -> Result<i64, Error> {
    let user = match utilisateur {
        Some(id) => id,
        None => tx.query_row("INSERT INTO users DEFAULT VALUES RETURNING id", [], |r| {
            r.get(0)
        })?,
    };
    let id = tx.query_row(
        "INSERT INTO accounts(id,user_id,server_profile_id,address,encrypted_secret)
             SELECT last_id+1,?1,?2,?3,?4 FROM mailbox_sequence RETURNING id",
        params![user, server.id, mailbox.address, encrypted],
        |r| r.get(0),
    )?;
    // Une seule visite pour la personne, jamais à l'ajout d'une boîte secondaire.
    if utilisateur.is_none() {
        tx.execute(
            "INSERT INTO welcome_letters(account_id, topic) VALUES(?1, 'bienvenue')",
            [id],
        )?;
    }
    crate::recyclage::flux_par_defaut(tx, id)?;
    Ok(id)
}

#[cfg(test)]
pub(super) fn open(
    db: &mut Connection,
    account_id: i64,
    address: String,
    token: &Token,
    previous: Option<Token>,
    ttl: u32,
) -> Result<CompteAuthentifie, Error> {
    ouvrir(db, account_id, address, token, previous, ttl, false)
}

pub(super) fn ouvrir(
    db: &mut Connection,
    account_id: i64,
    address: String,
    token: &Token,
    previous: Option<Token>,
    ttl: u32,
    confiance: bool,
) -> Result<CompteAuthentifie, Error> {
    let tx = db.transaction()?;
    if let Some(old) = previous {
        revoke(&tx, &old)?;
    }
    tx.execute("DELETE FROM sessions WHERE expires_at <= unixepoch()", [])?;
    let expires_at = tx.query_row(
        "INSERT INTO sessions(token_hash, account_id, expires_at)
         VALUES(?1, ?2, unixepoch() + ?3) RETURNING expires_at",
        params![token.hash().as_ref(), account_id, ttl],
        |row| row.get(0),
    )?;
    tx.execute(
        "INSERT INTO session_activity(token_hash, idle_seconds, persistent) VALUES(?1, ?2, ?3)",
        params![token.hash().as_ref(), ttl, confiance],
    )?;
    let (utilisateur, revision_tri, plusieurs_boites, recyclage_a_presenter, recyclage_recu_le) = tx.query_row(
        "SELECT a.user_id, r.screening_revision, o.primary_id=a.id AND
                EXISTS(SELECT 1 FROM accounts autre WHERE autre.user_id=a.user_id AND autre.id<>a.id),
                p.received_at IS NOT NULL AND p.read_at IS NULL, p.received_at
         FROM accounts a JOIN mailbox_owners o ON o.user_id=a.user_id
         JOIN account_revisions r ON r.account_id=a.id
         LEFT JOIN recycling_presentations p ON p.account_id=a.id AND NOT p.dismissed
         WHERE a.id=?1",
        [account_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
    )?;
    let bienvenue = bienvenue::lettres(&tx, account_id)?;
    tx.commit()?;
    Ok(CompteAuthentifie {
        bienvenue,
        account_id,
        address,
        expires_at,
        utilisateur,
        revision_tri,
        plusieurs_boites,
        a_reconnecter: Vec::new(),
        recyclage_a_presenter,
        recyclage_recu_le,
    })
}

pub(super) fn current(
    db: &Connection,
    token: &Token,
    cible: Option<i64>,
) -> rusqlite::Result<Option<CompteAuthentifie>> {
    db.query_row(
        "SELECT id,address,expires_at,user_id,screening_revision,manage AND
                EXISTS(SELECT 1 FROM accounts autre WHERE autre.user_id=s.user_id AND autre.id<>s.id),
                p.received_at IS NOT NULL AND p.read_at IS NULL, p.received_at
         FROM session_mailboxes s
         LEFT JOIN recycling_presentations p ON p.account_id=s.id AND NOT p.dismissed
         WHERE token_hash=?1 AND CASE WHEN ?2 IS NULL THEN active ELSE id=?2 END",
        params![token.hash().as_ref(), cible],
        |row| {
            Ok(CompteAuthentifie {
                account_id: row.get(0)?,
                address: row.get(1)?,
                expires_at: row.get(2)?,
                utilisateur: row.get(3)?,
                revision_tri: row.get(4)?,
                plusieurs_boites: row.get(5)?,
                a_reconnecter: Vec::new(),
                recyclage_a_presenter: row.get(6)?,
                recyclage_recu_le: row.get(7)?,
                bienvenue: Vec::new(),
            })
        },
    )
    .optional()
}

/// Seules les visites et interactions signalées par l’interface prolongent la session.
/// Une rafale de frappes ou de changements d’onglet ne prend pas le verrou d’écriture.
pub(super) fn prolonger(
    db: &crate::db::Database,
    token: &Token,
    compte: i64,
) -> Result<Option<(i64, Option<u32>)>, Error> {
    let cle = token.hash();
    let regle = db.reader()?.query_row(
        "SELECT idle_seconds, persistent FROM session_activity JOIN sessions USING(token_hash)
         WHERE token_hash=?1 AND expires_at<=unixepoch()+idle_seconds-min(300,max(1,idle_seconds/10))",
        [cle.as_ref()],
        |r| Ok((r.get::<_, u32>(0)?, r.get::<_, bool>(1)?)),
    ).optional()?;
    let Some((ttl, confiance)) = regle else {
        return Ok(None);
    };
    // L’expiration, une déconnexion ou le retrait de la boîte peuvent avoir eu lieu
    // depuis la lecture. Ne jamais recréer une session ni raccourcir son échéance.
    let fin = db
        .writer()?
        .query_row(
            "UPDATE sessions SET expires_at=max(expires_at,unixepoch()+?2)
         WHERE token_hash=?1 AND expires_at>unixepoch()
           AND EXISTS(SELECT 1 FROM session_mailboxes WHERE token_hash=?1 AND id=?3)
         RETURNING expires_at",
            params![cle.as_ref(), ttl, compte],
            |r| r.get(0),
        )
        .optional()?;
    Ok(fin.map(|fin| (fin, confiance.then_some(ttl))))
}

pub(super) fn revoke(db: &Connection, token: &Token) -> rusqlite::Result<usize> {
    db.execute(
        "DELETE FROM sessions WHERE token_hash=?1",
        [token.hash().as_ref()],
    )
}
