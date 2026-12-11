//! Une copie refusée par le contrôle de version garde sa propre identité et ses fichiers.

use std::{fs, path::PathBuf};

use rusqlite::{Connection, params};

use super::stockage::{Brouillon, Demande, Obstacle, lire};
use crate::{Error, db::Database, identites::Identite};

/// Les identifiants de pièces sont uniques dans le compte, y compris pour une copie.
fn id_piece(copie: &str, piece: &str) -> String {
    let empreinte =
        ring::digest::digest(&ring::digest::SHA256, format!("{copie}/{piece}").as_bytes());
    let h = hex::encode(&empreinte.as_ref()[..16]);
    format!(
        "{}-{}-{}-{}-{}",
        &h[..8],
        &h[8..12],
        &h[12..16],
        &h[16..20],
        &h[20..]
    )
}

fn copier_pieces(
    tx: &Connection,
    db: &Database,
    compte: i64,
    source: &str,
    copie: &str,
    crees: &mut Vec<PathBuf>,
) -> Result<(), Error> {
    let mut requete = tx
        .prepare("SELECT id,location FROM draft_attachments WHERE account_id=?1 AND draft_id=?2")?;
    let pieces = requete.query_map(params![compte, source], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    })?;
    for piece in pieces {
        let (ancienne, emplacement) = piece?;
        let id = id_piece(copie, &ancienne);
        let lieu = format!("{compte}/{id}");
        tx.execute(
            "INSERT INTO draft_attachments(account_id,draft_id,id,name,media_type,size,received,location)
             SELECT account_id,?3,?4,name,media_type,size,received,?5 FROM draft_attachments
             WHERE account_id=?1 AND id=?2",
            params![compte, ancienne, copie, id, lieu],
        )?;
        let cible = db.fichiers().join(lieu);
        crees.push(cible.clone());
        fs::copy(db.fichiers().join(emplacement), cible)?;
    }
    Ok(())
}

pub(super) fn creer(
    db: &Database,
    compte: i64,
    id: &str,
    source: &str,
    demande: &Demande,
    demandee: Option<&Identite>,
) -> Result<Result<Brouillon, Obstacle>, Error> {
    let mut writer = db.writer()?;
    let tx = writer.transaction()?;
    let mut fichiers = Vec::new();
    let resultat = (|| {
        let cree = tx.execute(
            "INSERT INTO drafts(account_id,id,identity,recipients,subject,body_text,body_html,conflict_of,
                       in_reply_to,reference_ids,forwarded,origin,origin_thread,kind,identity_name,format)
             SELECT a.id,?2,coalesce(?8,d.identity,i.address),?4,?5,?6,?7,?3,
                    d.in_reply_to,coalesce(d.reference_ids,'[]'),coalesce(d.forwarded,'[]'),d.origin,d.origin_thread,d.kind,
                    CASE WHEN ?8 IS NULL THEN coalesce(d.identity_name,i.display_name) ELSE ?9 END,?10
             FROM accounts a LEFT JOIN drafts d ON d.account_id=a.id AND d.id=?3 AND NOT d.deleted
                 LEFT JOIN identities i ON i.account_id=a.id AND i.is_default
             WHERE a.id=?1 ON CONFLICT(account_id,id) DO NOTHING",
            params![compte, id, source, serde_json::to_string(&demande.destinataires)?,
                    demande.objet, demande.texte, demande.html,
                    demandee.map(|i| &i.adresse), demandee.map(|i| &i.nom),
                    demande.format.colonne()],
        )?;
        if cree == 1 {
            tx.execute(
                "INSERT INTO draft_forward_sources SELECT account_id,?2,source
                 FROM draft_forward_sources WHERE account_id=?1 AND draft_id=?3",
                params![compte, id, source],
            )?;
            tx.execute(
                "INSERT INTO draft_originals(account_id,draft_id,source)
                 SELECT account_id,?2,source FROM draft_originals WHERE account_id=?1 AND draft_id=?3",
                params![compte,id,source],
            )?;
            copier_pieces(&tx, db, compte, source, id, &mut fichiers)?;
        }
        let copie = lire(&tx, compte, id)?
            .filter(|b| b.conflit_de.as_deref() == Some(source) && b.porte(demande));
        tx.commit()?;
        Ok(copie.ok_or(Obstacle::Perime))
    })();
    if resultat.is_err() {
        for fichier in fichiers {
            let _ = fs::remove_file(fichier);
        }
    }
    resultat
}
