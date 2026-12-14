//! Le fournisseur réglé, les identités liées, les autorisations en cours et les identités en
//! attente de leur première boîte.
use ring::{aead::LessSafeKey, digest::Digest};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use super::super::secret::ouvrir_secret_client;
use super::client::Autorisation;
use crate::Error;

/// Le fournisseur tel que l’administration le voit, sans son secret client.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub(crate) struct Fournisseur {
    pub emetteur: String,
    pub client: String,
    pub libelle: String,
    /// Adresse de retour déclarée chez le fournisseur.
    pub retour: String,
    /// Politique d’une identité inconnue : la rattacher à la première boîte qu’elle prouve,
    /// ou la refuser.
    pub creation: bool,
}

/// Le fournisseur et son secret client, ouvert le temps d’une connexion.
pub(crate) struct Reglage {
    pub emetteur: String,
    pub client: String,
    pub secret: String,
    pub retour: String,
    pub creation: bool,
}

/// Une identité vérifiée par le fournisseur.
pub(crate) struct Identite {
    pub emetteur: String,
    pub sujet: String,
    pub courriel: Option<String>,
}

/// Une autorisation en cours, reprise au retour du navigateur.
pub(super) struct Tentative {
    pub nonce: String,
    pub verificateur: String,
    pub confiance: bool,
    /// Haché du jeton de la session qui rattache l’identité, s’il y en a une.
    pub session: Option<Vec<u8>>,
}

/// La boîte principale du profil d’une identité, et toutes ses boîtes.
pub(super) struct Profil {
    pub principale: i64,
    pub adresse: String,
    pub boites: Vec<i64>,
}

const SELECTION: &str = "SELECT issuer, client_id, label, redirect_uri, creation, encrypted_secret FROM federation_provider";

fn lire(r: &rusqlite::Row<'_>) -> rusqlite::Result<(Fournisseur, Vec<u8>)> {
    Ok((
        Fournisseur {
            emetteur: r.get(0)?,
            client: r.get(1)?,
            libelle: r.get(2)?,
            retour: r.get(3)?,
            creation: r.get(4)?,
        },
        r.get(5)?,
    ))
}

pub(crate) fn fournisseur(db: &Connection) -> rusqlite::Result<Option<Fournisseur>> {
    Ok(db
        .query_row(SELECTION, [], lire)
        .optional()?
        .map(|(fournisseur, _)| fournisseur))
}

pub(super) fn reglage(db: &Connection, cle: &LessSafeKey) -> Result<Option<Reglage>, Error> {
    let Some((f, mut scelle)) = db.query_row(SELECTION, [], lire).optional()? else {
        return Ok(None);
    };
    let secret = ouvrir_secret_client(cle, &f.emetteur, &f.client, &mut scelle)?;
    Ok(Some(Reglage {
        emetteur: f.emetteur,
        client: f.client,
        secret,
        retour: f.retour,
        creation: f.creation,
    }))
}

/// Enregistre le fournisseur. Sans nouveau secret, l’ancien ne reste que pour le même
/// émetteur et le même client : sinon rien ne change et la fonction rend `false`.
pub(crate) fn enregistrer(
    db: &Connection,
    f: &Fournisseur,
    secret: Option<Vec<u8>>,
) -> rusqlite::Result<bool> {
    let modifies = match secret {
        Some(scelle) => db.execute(
            "INSERT INTO federation_provider
                (singleton, issuer, client_id, encrypted_secret, label, redirect_uri, creation)
             VALUES (1, ?1, ?2, ?6, ?3, ?4, ?5)
             ON CONFLICT (singleton) DO UPDATE SET issuer = excluded.issuer,
                client_id = excluded.client_id, encrypted_secret = excluded.encrypted_secret,
                label = excluded.label, redirect_uri = excluded.redirect_uri,
                creation = excluded.creation",
            params![
                f.emetteur, f.client, f.libelle, f.retour, f.creation, scelle
            ],
        )?,
        None => db.execute(
            "UPDATE federation_provider SET label = ?3, redirect_uri = ?4, creation = ?5
             WHERE issuer = ?1 AND client_id = ?2",
            params![f.emetteur, f.client, f.libelle, f.retour, f.creation],
        )?,
    };
    Ok(modifies == 1)
}

/// Retire le fournisseur et ses autorisations en cours. Les identités liées restent, pour
/// le jour où il revient.
pub(crate) fn retirer(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch(
        "DELETE FROM federation_provider;
         DELETE FROM federation_attempts;
         DELETE FROM federation_pending;",
    )
}

pub(super) fn commencer(
    db: &Connection,
    state: &Digest,
    autorisation: &Autorisation,
    (confiance, session): (bool, Option<&[u8]>),
    duree: u32,
) -> rusqlite::Result<()> {
    db.execute(
        "DELETE FROM federation_attempts WHERE expires_at <= unixepoch()",
        [],
    )?;
    db.execute(
        "INSERT INTO federation_attempts
            (state_hash, nonce, verifier, trusted, session_hash, expires_at)
         VALUES (?1, ?2, ?3, ?4, ?5, unixepoch() + ?6)",
        params![
            state.as_ref(),
            autorisation.nonce,
            autorisation.verificateur,
            confiance,
            session,
            duree
        ],
    )?;
    Ok(())
}

/// Reprend une autorisation : une seule fois, et avant son échéance.
pub(super) fn reprendre(db: &Connection, state: &Digest) -> rusqlite::Result<Option<Tentative>> {
    let tentative = db
        .query_row(
            "DELETE FROM federation_attempts WHERE state_hash = ?1
             RETURNING nonce, verifier, trusted, session_hash, expires_at > unixepoch()",
            [state.as_ref()],
            |r| {
                Ok((
                    Tentative {
                        nonce: r.get(0)?,
                        verificateur: r.get(1)?,
                        confiance: r.get(2)?,
                        session: r.get(3)?,
                    },
                    r.get::<_, bool>(4)?,
                ))
            },
        )
        .optional()?;
    Ok(tentative.and_then(|(tentative, valide)| valide.then_some(tentative)))
}

pub(super) fn profil(db: &Connection, identite: &Identite) -> rusqlite::Result<Option<Profil>> {
    let principale: Option<(i64, String)> = db
        .query_row(
            "SELECT a.id, a.address FROM federated_identities f
             JOIN mailbox_owners o ON o.user_id = f.user_id
             JOIN accounts a ON a.id = o.primary_id
             WHERE f.issuer = ?1 AND f.subject = ?2",
            params![identite.emetteur, identite.sujet],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((principale, adresse)) = principale else {
        return Ok(None);
    };
    let mut requete = db.prepare(
        "SELECT id FROM accounts WHERE user_id = (SELECT user_id FROM accounts WHERE id = ?1)
         ORDER BY id",
    )?;
    let boites = requete
        .query_map([principale], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(Some(Profil {
        principale,
        adresse,
        boites,
    }))
}

pub(super) fn mettre_en_attente(
    db: &Connection,
    jeton: &Digest,
    identite: &Identite,
    duree: u32,
) -> rusqlite::Result<()> {
    db.execute(
        "DELETE FROM federation_pending WHERE expires_at <= unixepoch()",
        [],
    )?;
    db.execute(
        "INSERT INTO federation_pending (token_hash, issuer, subject, email, expires_at)
         VALUES (?1, ?2, ?3, ?4, unixepoch() + ?5)",
        params![
            jeton.as_ref(),
            identite.emetteur,
            identite.sujet,
            identite.courriel,
            duree
        ],
    )?;
    Ok(())
}

/// Ce que devient une identité en attente quand une boîte vient d’être prouvée.
#[derive(Debug, PartialEq)]
pub(super) enum Rattachement {
    /// L’identité ouvre désormais le profil de cette boîte.
    Fait,
    /// La boîte n’est pas la principale de son profil : l’identité attend toujours.
    NonPrincipale,
    /// Plus rien n’attend : rattachement échu ou déjà fait.
    Echu,
}

/// Lie l’identité en attente au profil dont `compte` est la boîte principale. Une boîte
/// secondaire ne suffit pas : l’identité ouvrirait tout le profil.
pub(super) fn rattacher_attente(
    db: &mut Connection,
    jeton: &Digest,
    compte: i64,
) -> rusqlite::Result<Rattachement> {
    let tx = db.transaction()?;
    let attente: Option<(String, String)> = tx
        .query_row(
            "DELETE FROM federation_pending WHERE token_hash = ?1 AND expires_at > unixepoch()
             RETURNING issuer, subject",
            [jeton.as_ref()],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((emetteur, sujet)) = attente else {
        return Ok(Rattachement::Echu);
    };
    let profil: Option<i64> = tx
        .query_row(
            "SELECT user_id FROM mailbox_owners WHERE primary_id = ?1",
            [compte],
            |r| r.get(0),
        )
        .optional()?;
    let Some(profil) = profil else {
        // L’annulation de la transaction garde l’identité en attente.
        return Ok(Rattachement::NonPrincipale);
    };
    tx.execute(
        "INSERT INTO federated_identities (issuer, subject, user_id) VALUES (?1, ?2, ?3)
         ON CONFLICT DO NOTHING",
        params![emetteur, sujet, profil],
    )?;
    tx.commit()?;
    Ok(Rattachement::Fait)
}

pub(super) fn abandonner(db: &Connection, jeton: &Digest) -> rusqlite::Result<()> {
    db.execute(
        "DELETE FROM federation_pending WHERE token_hash = ?1",
        [jeton.as_ref()],
    )?;
    Ok(())
}

/// Ce que devient une identité qu’une session rattache à son profil.
#[derive(Debug, PartialEq)]
pub(super) enum Lien {
    Fait,
    /// L’identité ouvre déjà un autre profil.
    AutreProfil,
    /// La session a expiré, ou elle ne gère pas le profil.
    SessionPerdue,
}

pub(super) fn lier(
    db: &mut Connection,
    session: &[u8],
    identite: &Identite,
) -> rusqlite::Result<Lien> {
    let tx = db.transaction()?;
    let profil: Option<i64> = tx
        .query_row(
            "SELECT user_id FROM session_mailboxes WHERE token_hash = ?1 AND manage LIMIT 1",
            [session],
            |r| r.get(0),
        )
        .optional()?;
    let Some(profil) = profil else {
        return Ok(Lien::SessionPerdue);
    };
    let existant: Option<i64> = tx
        .query_row(
            "SELECT user_id FROM federated_identities WHERE issuer = ?1 AND subject = ?2",
            params![identite.emetteur, identite.sujet],
            |r| r.get(0),
        )
        .optional()?;
    match existant {
        Some(autre) if autre != profil => return Ok(Lien::AutreProfil),
        Some(_) => {}
        None => {
            tx.execute(
                "INSERT INTO federated_identities (issuer, subject, user_id) VALUES (?1, ?2, ?3)",
                params![identite.emetteur, identite.sujet, profil],
            )?;
        }
    }
    tx.commit()?;
    Ok(Lien::Fait)
}

/// Délie les identités du profil que gère cette session ; `None` sans session de gestion.
pub(super) fn detacher(db: &Connection, session: &Digest) -> rusqlite::Result<Option<usize>> {
    let profil: Option<i64> = db
        .query_row(
            "SELECT user_id FROM session_mailboxes WHERE token_hash = ?1 AND manage LIMIT 1",
            [session.as_ref()],
            |r| r.get(0),
        )
        .optional()?;
    profil
        .map(|profil| {
            db.execute(
                "DELETE FROM federated_identities WHERE user_id = ?1",
                [profil],
            )
        })
        .transpose()
}

/// Ce que la page de connexion et les réglages montrent du fournisseur.
#[derive(Debug, Default, PartialEq, Serialize)]
pub(super) struct Annonce {
    #[serde(skip_serializing_if = "Option::is_none")]
    fournisseur: Option<Public>,
}

#[derive(Debug, PartialEq, Serialize)]
struct Public {
    libelle: String,
    /// L’identité reconnue qui attend sa première boîte.
    #[serde(skip_serializing_if = "Option::is_none")]
    attente: Option<String>,
    /// Pour une session de gestion : une identité de ce fournisseur ouvre-t-elle le profil ?
    #[serde(skip_serializing_if = "Option::is_none")]
    rattachee: Option<bool>,
}

pub(super) fn annonce(
    db: &Connection,
    attente: Option<&Digest>,
    session: Option<&Digest>,
) -> rusqlite::Result<Annonce> {
    let fournisseur: Option<(String, String)> = db
        .query_row("SELECT label, issuer FROM federation_provider", [], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .optional()?;
    let Some((libelle, emetteur)) = fournisseur else {
        return Ok(Annonce::default());
    };
    let attente = attente
        .map(|jeton| {
            db.query_row(
                "SELECT coalesce(email, subject) FROM federation_pending
                 WHERE token_hash = ?1 AND issuer = ?2 AND expires_at > unixepoch()",
                params![jeton.as_ref(), emetteur],
                |r| r.get(0),
            )
            .optional()
        })
        .transpose()?
        .flatten();
    let rattachee = session
        .map(|jeton| {
            db.query_row(
                "SELECT EXISTS (SELECT 1 FROM federated_identities f
                    WHERE f.issuer = ?2 AND f.user_id = s.user_id)
                 FROM session_mailboxes s WHERE s.token_hash = ?1 AND s.manage LIMIT 1",
                params![jeton.as_ref(), emetteur],
                |r| r.get(0),
            )
            .optional()
        })
        .transpose()?
        .flatten();
    Ok(Annonce {
        fournisseur: Some(Public {
            libelle,
            attente,
            rattachee,
        }),
    })
}
