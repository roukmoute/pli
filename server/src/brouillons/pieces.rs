//! Pièces jointes d’un brouillon. Leurs octets arrivent par morceaux et s’écrivent
//! dans le dossier des fichiers du compte.

use std::{
    env,
    fs::{self, File, OpenOptions},
    io::{self, Seek, SeekFrom, Write},
};

use axum::body::Bytes;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use crate::{
    Error,
    db::Database,
    mes_fichiers::{
        quota::{self, Espace, Quota},
        stockage::Fichier,
    },
};

/// Taille autorisée pour une pièce, en octets.
#[derive(Clone, Copy)]
pub(crate) struct Limite(pub u64);

impl Limite {
    pub(crate) fn from_env() -> Result<Self, Error> {
        Self::parse(env::var("WEBMAIL_MAX_ATTACHMENT_MB").ok().as_deref())
    }

    pub(crate) fn parse(mo: Option<&str>) -> Result<Self, Error> {
        let mo = mo.filter(|valeur| !valeur.is_empty()).unwrap_or("25");
        match mo.parse::<u64>() {
            Ok(mo) if (1..=1024).contains(&mo) => Ok(Self(mo * 1024 * 1024)),
            _ => Err("WEBMAIL_MAX_ATTACHMENT_MB doit être un entier de 1 à 1024.".into()),
        }
    }
}

#[derive(Debug, Serialize)]
pub(crate) struct PieceJointe {
    pub id: String,
    pub nom: String,
    #[serde(rename = "type")]
    pub media: String,
    pub taille: i64,
    /// Octets déjà écrits : le prochain morceau commence là.
    pub recu: i64,
    pub etat: String,
    #[serde(skip)]
    pub(super) emplacement: String,
}

/// Morceau d’une pièce, avec ce que le navigateur en déclare.
pub(crate) struct Morceau {
    pub piece: String,
    pub nom: String,
    pub media: String,
    pub taille: u64,
    pub position: u64,
    pub octets: Bytes,
}

pub(crate) enum Reception {
    Recue(PieceJointe),
    /// Le morceau ne commence pas où la pièce s’arrête : elle est rendue telle quelle.
    Decalee(PieceJointe),
    TropGrosse,
    /// La pièce dépasserait le quota du compte : le brouillon reste tel qu’il était.
    Pleine(Espace),
    /// Le morceau dépasse la taille déclarée.
    Debordee,
    Introuvable,
}

const COLONNES: &str = "id,name,media_type,size,received,state,location";

fn piece(r: &rusqlite::Row<'_>) -> rusqlite::Result<PieceJointe> {
    Ok(PieceJointe {
        id: r.get(0)?,
        nom: r.get(1)?,
        media: r.get(2)?,
        taille: r.get(3)?,
        recu: r.get(4)?,
        etat: r.get(5)?,
        emplacement: r.get(6)?,
    })
}

/// Pièces du brouillon, dans l’ordre où elles ont été jointes.
pub(crate) fn lister(
    db: &Connection,
    compte: i64,
    brouillon: &str,
) -> rusqlite::Result<Vec<PieceJointe>> {
    db.prepare(&format!(
        "SELECT {COLONNES} FROM draft_attachments
         WHERE account_id=?1 AND draft_id=?2 ORDER BY rowid"
    ))?
    .query_map(params![compte, brouillon], piece)?
    .collect()
}

fn lire(
    db: &Connection,
    compte: i64,
    brouillon: &str,
    id: &str,
) -> rusqlite::Result<Option<PieceJointe>> {
    db.query_row(
        &format!(
            "SELECT {COLONNES} FROM draft_attachments
             WHERE account_id=?1 AND draft_id=?2 AND id=?3"
        ),
        params![compte, brouillon, id],
        piece,
    )
    .optional()
}

// Crée la pièce à son premier morceau, et la rend. Sans brouillon, ou sous
// l’identifiant d’une pièce d’un autre brouillon, rien n’est créé.
fn declarer(
    db: &Connection,
    compte: i64,
    brouillon: &str,
    morceau: &Morceau,
) -> Result<Option<PieceJointe>, Error> {
    db.execute(
        "INSERT INTO draft_attachments(account_id,draft_id,id,name,media_type,size,location)
         SELECT account_id,id,?3,?4,?5,?6,?7 FROM drafts
         WHERE account_id=?1 AND id=?2 AND NOT deleted
         ON CONFLICT(account_id,id) DO NOTHING",
        params![
            compte,
            brouillon,
            morceau.piece,
            morceau.nom,
            morceau.media,
            i64::try_from(morceau.taille)?,
            format!("{compte}/{}", morceau.piece)
        ],
    )?;
    Ok(lire(db, compte, brouillon, &morceau.piece)?)
}

/// Déclare la pièce à son premier morceau, si le quota du compte peut la recevoir. Sans
/// place, rend l’espace du compte ; sans brouillon, rien.
fn nouvelle(
    db: &Connection,
    compte: i64,
    brouillon: &str,
    morceau: &Morceau,
    quota: Quota,
) -> Result<Result<Option<PieceJointe>, Espace>, Error> {
    let espace = quota::espace(db, compte, quota)?;
    if espace.manque(morceau.taille) {
        return Ok(Err(espace));
    }
    Ok(Ok(declarer(db, compte, brouillon, morceau)?))
}

// Écrit le morceau dans le fichier s’il suit les octets reçus, et dit s’il y est.
// À la position 0, une pièce incomplète recommence. Un morceau arrivé en retard ne
// récrit pas une pièce complète.
fn poser(fichier: &mut File, morceau: &Morceau, recu: u64, taille: u64) -> io::Result<bool> {
    let debut = if morceau.position == 0 && recu < taille {
        0
    } else {
        recu
    };
    let suite = morceau.position == debut;
    if suite {
        fichier.set_len(debut)?;
        fichier.seek(SeekFrom::End(0))?;
        fichier.write_all(&morceau.octets)?;
    }
    Ok(suite)
}

/// Écrit le morceau à la suite de ce que la pièce a déjà reçu. Le premier morceau
/// crée la pièce. Un morceau à la position 0 recommence une pièce incomplète.
pub(crate) fn recevoir(
    db: &Database,
    compte: i64,
    brouillon: &str,
    morceau: &Morceau,
    limite: Limite,
    quota: Quota,
) -> Result<Reception, Error> {
    let mut writer = db.writer()?;
    let tx = writer.transaction()?;
    let connue = match lire(&tx, compte, brouillon, &morceau.piece)? {
        Some(connue) => connue,
        None if morceau.taille > limite.0 => return Ok(Reception::TropGrosse),
        None => match nouvelle(&tx, compte, brouillon, morceau, quota)? {
            Err(espace) => return Ok(Reception::Pleine(espace)),
            Ok(None) => return Ok(Reception::Introuvable),
            Ok(Some(creee)) => creee,
        },
    };
    let taille = u64::try_from(connue.taille)?;
    let fin = morceau.position + morceau.octets.len() as u64;
    if fin > taille {
        return Ok(Reception::Debordee);
    }
    fs::create_dir_all(db.fichiers().join(compte.to_string()))?;
    let mut fichier = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(false)
        .open(db.fichiers().join(&connue.emplacement))?;
    // Après un arrêt brutal, le fichier fait foi s’il est plus court que le compte.
    let recu = u64::try_from(connue.recu)?.min(fichier.metadata()?.len());
    let suite = poser(&mut fichier, morceau, recu, taille)?;
    tx.execute(
        "UPDATE draft_attachments SET received=?3 WHERE account_id=?1 AND id=?2",
        params![
            compte,
            connue.id,
            i64::try_from(if suite { fin } else { recu })?
        ],
    )?;
    let ecrite = lire(&tx, compte, brouillon, &morceau.piece)?.ok_or("Pièce disparue.")?;
    tx.commit()?;
    Ok(if suite {
        Reception::Recue(ecrite)
    } else {
        Reception::Decalee(ecrite)
    })
}

/// Issue d’une copie d’un fichier de « Mes fichiers » dans un brouillon.
pub(crate) enum Copie {
    Faite(PieceJointe),
    TropGrosse,
    /// La copie dépasserait le quota : l’espace du compte et la taille de la copie.
    Pleine(Espace, u64),
    /// Brouillon inconnu, ou identifiant de pièce déjà pris.
    Introuvable,
}

/// Joint au brouillon une copie figée du fichier : renommer ou supprimer l’original ne change
/// plus la pièce. La copie compte dans le quota du compte.
pub(crate) fn copier(
    db: &Database,
    compte: i64,
    brouillon: &str,
    piece: &str,
    source: &Fichier,
    limite: Limite,
    quota: Quota,
) -> Result<Copie, Error> {
    if source.taille > limite.0 {
        return Ok(Copie::TropGrosse);
    }
    let mut writer = db.writer()?;
    let tx = writer.transaction()?;
    let espace = quota::espace(&tx, compte, quota)?;
    if espace.manque(source.taille) {
        return Ok(Copie::Pleine(espace, source.taille));
    }
    let morceau = Morceau {
        piece: piece.to_string(),
        nom: source.nom.clone(),
        media: source.media.clone(),
        taille: source.taille,
        position: 0,
        octets: Bytes::new(),
    };
    let Some(declaree) = declarer(&tx, compte, brouillon, &morceau)?.filter(|p| p.recu == 0) else {
        return Ok(Copie::Introuvable);
    };
    fs::create_dir_all(db.fichiers().join(compte.to_string()))?;
    let cible = db.fichiers().join(&declaree.emplacement);
    let copies = fs::copy(db.fichiers().join(&source.emplacement), &cible);
    if copies.as_ref().ok() != Some(&source.taille) {
        effacer(db, &declaree.emplacement);
        return Err(copies
            .err()
            .map_or_else(|| "Copie incomplète.".into(), Error::from));
    }
    tx.execute(
        "UPDATE draft_attachments SET received=size WHERE account_id=?1 AND id=?2",
        params![compte, declaree.id],
    )?;
    let copiee = lire(&tx, compte, brouillon, &declaree.id)?.ok_or("Pièce disparue.")?;
    if let Err(panne) = tx.commit() {
        effacer(db, &declaree.emplacement);
        return Err(panne.into());
    }
    Ok(Copie::Faite(copiee))
}

// Un fichier déjà absent ne gêne pas le retrait.
pub(super) fn effacer(db: &Database, emplacement: &str) {
    let _ = fs::remove_file(db.fichiers().join(emplacement));
}

/// Octets d’une pièce complète du brouillon, que le navigateur relit pour la chiffrer.
pub(crate) fn octets(
    db: &Database,
    compte: i64,
    brouillon: &str,
    id: &str,
) -> Result<Option<Vec<u8>>, Error> {
    let piece = lire(&*db.reader()?, compte, brouillon, id)?;
    let Some(piece) = piece.filter(|p| p.recu == p.taille) else {
        return Ok(None);
    };
    Ok(Some(fs::read(db.fichiers().join(&piece.emplacement))?))
}

/// Retire une pièce du brouillon, avec son fichier.
pub(crate) fn retirer(
    db: &Database,
    compte: i64,
    brouillon: &str,
    id: &str,
) -> Result<bool, Error> {
    let emplacement: Option<String> = db
        .writer()?
        .query_row(
            "DELETE FROM draft_attachments WHERE account_id=?1 AND draft_id=?2 AND id=?3
             RETURNING location",
            params![compte, brouillon, id],
            |r| r.get(0),
        )
        .optional()?;
    let Some(emplacement) = emplacement else {
        return Ok(false);
    };
    effacer(db, &emplacement);
    Ok(true)
}

/// Retire les pièces de la base. Les fichiers pourront être effacés après le commit.
pub(super) fn detacher(
    writer: &Connection,
    compte: i64,
    brouillon: &str,
) -> rusqlite::Result<Vec<String>> {
    writer
        .prepare(
            "DELETE FROM draft_attachments WHERE account_id=?1 AND draft_id=?2 RETURNING location",
        )?
        .query_map(params![compte, brouillon], |r| r.get(0))?
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn la_limite_va_de_1_a_1024_mo_et_vaut_25_mo_par_defaut() {
        for (texte, octets) in [
            (None, 26_214_400),
            (Some(""), 26_214_400),
            (Some("1"), 1_048_576),
            (Some("1024"), 1_073_741_824),
        ] {
            assert_eq!(Limite::parse(texte).unwrap().0, octets, "{texte:?}");
        }
        for texte in ["0", "1025", "-3", "vingt", " 25", "2.5"] {
            let erreur = Limite::parse(Some(texte)).err().unwrap().to_string();
            assert_eq!(
                erreur,
                "WEBMAIL_MAX_ATTACHMENT_MB doit être un entier de 1 à 1024."
            );
        }
    }
}
