use super::*;
use ring::aead::LessSafeKey;
use rusqlite::{OptionalExtension, params};

pub(in crate::session) fn neuve(db: &Connection) -> rusqlite::Result<bool> {
    db.query_row(
        "SELECT NOT EXISTS(SELECT 1 FROM installation)
        AND NOT EXISTS(SELECT 1 FROM server_profiles)
        AND NOT EXISTS(SELECT 1 FROM users)",
        [],
        |r| r.get(0),
    )
}

pub(crate) fn sur_invitation(db: &Connection) -> rusqlite::Result<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM installation WHERE invitations_only)",
        [],
        |r| r.get(0),
    )
}

pub(super) fn occupee(db: &Connection, adresse: &str) -> rusqlite::Result<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM accounts WHERE address=?1 COLLATE NOCASE)",
        [adresse],
        |r| r.get(0),
    )
}

impl Autorisation {
    // Recontrôlé dans la transaction après les deux authentifications distantes.
    pub(super) fn verifier(
        &self,
        db: &Connection,
        adresse: &str,
    ) -> rusqlite::Result<Result<(), ApiError>> {
        let valide = match self {
            Self::Premiere => neuve(db)?,
            Self::Invite(t) => invitations::adresse(db, t)?.as_deref() == Some(adresse),
        };
        Ok(if !valide {
            Err(ferme())
        } else if occupee(db, adresse)? {
            Err(deja_inscrite())
        } else {
            Ok(())
        })
    }
}

pub(super) fn inscrire(
    db: &mut Connection,
    cle: &LessSafeKey,
    droit: Autorisation,
    p: Inscription,
) -> Result<Result<i64, ApiError>, Error> {
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let adresse = &p.boite.address;
    if let Err(e) = droit.verifier(&tx, adresse)? {
        return Ok(Err(e));
    }
    let serveur =
        admin::save(&tx, None, p.profil)?.ok_or("Enregistrement du serveur impossible")?;
    let secret = secret::encrypt(cle, serveur.id, adresse, p.secret)?;
    let id = store::nouvelle(&tx, &p.boite, &serveur, &secret, None)?;
    let (login, secret) = match p.envoi {
        Some(envoi) => (
            Some(envoi.identifiant),
            Some(chiffrer_jeton(cle, Jeton::Smtp, id, envoi.secret)?),
        ),
        None => (None, None),
    };
    tx.execute("INSERT INTO personal_mailboxes(account_id,address,smtp_login,smtp_secret) VALUES(?1,?2,?3,?4)",
        params![id,adresse,login,secret])?;
    tx.execute(
        "UPDATE identities SET display_name=?2 WHERE account_id=?1 AND is_default",
        params![id, p.nom],
    )?;
    match droit {
        Autorisation::Premiere => tx.execute("UPDATE installation SET invitations_only=1", [])?,
        Autorisation::Invite(t) => tx.execute(
            "DELETE FROM invitations WHERE token_hash=?1",
            [t.hash().as_ref()],
        )?,
    };
    tx.commit()?;
    Ok(Ok(id))
}

pub(crate) fn secret_smtp(
    db: &Connection,
    cle: &LessSafeKey,
    id: i64,
) -> Result<Option<(String, String)>, Error> {
    let envoi=db.query_row("SELECT smtp_login,smtp_secret FROM personal_mailboxes WHERE account_id=?1 AND smtp_secret IS NOT NULL",[id],
        |r|Ok((r.get(0)?,r.get::<_,Vec<u8>>(1)?))).optional()?;
    envoi
        .map(|(login, mut secret)| {
            Ok((login, dechiffrer_jeton(cle, Jeton::Smtp, id, &mut secret)?))
        })
        .transpose()
}
