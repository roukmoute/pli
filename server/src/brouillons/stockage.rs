//! Brouillons enregistrés et suivi de leur dépôt dans la messagerie.

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use super::{
    lettre,
    pieces::{self, PieceJointe},
    reponse::{self, Boite, Genre, Piece},
};
use crate::{
    Error,
    db::Database,
    identites::{Format, stockage as identites},
    lecture::Lieu,
};

#[derive(Debug, Deserialize, PartialEq, Serialize)]
pub(crate) struct Contact {
    pub address: String,
    #[serde(default)]
    pub name: Option<String>,
}

#[derive(Debug, Default, Deserialize, PartialEq, Serialize)]
pub(crate) struct Destinataires {
    #[serde(default)]
    pub to: Vec<Contact>,
    #[serde(default)]
    pub cc: Vec<Contact>,
    #[serde(default)]
    pub bcc: Vec<Contact>,
}

impl Destinataires {
    pub fn tous(&self) -> impl Iterator<Item = &Contact> {
        self.to.iter().chain(&self.cc).chain(&self.bcc)
    }
}

/// Enregistrement demandé par le navigateur, à partir de la version qu’il a lue.
#[derive(Deserialize)]
pub(crate) struct Demande {
    pub version_attendue: u32,
    pub conflit_de: Option<String>,
    pub destinataires: Destinataires,
    pub objet: String,
    pub texte: String,
    pub html: String,
    /// Adresse de l’identité choisie. Absente, un nouveau brouillon prend l’identité par
    /// défaut de la boîte, et un brouillon existant garde la sienne.
    #[serde(default)]
    pub identite: Option<String>,
    /// Un brouillon en texte n’a pas de corps HTML.
    #[serde(default)]
    pub format: Format,
}

impl Demande {
    pub(super) fn conflit_valide(&self, id: &str) -> bool {
        self.conflit_de.as_ref().is_none_or(|source| {
            self.version_attendue == 0 && source != id && crate::operations::identifiant(source)
        })
    }
}

#[derive(Debug, Serialize)]
pub(crate) struct Brouillon {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conflit_de: Option<String>,
    pub version: u32,
    pub identite: String,
    /// Nom affiché de l’identité quand le brouillon l’a prise : le changer ensuite ne
    /// touche pas ce brouillon.
    pub nom_identite: String,
    pub format: Format,
    pub destinataires: Destinataires,
    pub objet: String,
    pub texte: String,
    pub html: String,
    pub modifie: i64,
    pub depot: String,
    /// Message-ID de la lettre à laquelle ce brouillon répond, sans chevrons.
    pub en_reponse_a: Option<String>,
    pub references: Vec<String>,
    /// Lettre d’origine d’une réponse ou d’un transfert.
    pub origine: Option<Origine>,
    /// Pièces de la lettre transférée, reprises par référence.
    pub pieces_reprises: Vec<Piece>,
    /// Fichiers joints, avec ce que le serveur en a déjà reçu.
    pub pieces: Vec<PieceJointe>,
}

#[derive(Debug, Serialize)]
pub(crate) struct Origine {
    pub message: String,
    pub fil: Option<String>,
    pub genre: String,
}

impl Brouillon {
    // Vrai juste après l’écriture de la demande, et au rejeu d’une demande déjà écrite.
    pub(super) fn porte(&self, demande: &Demande) -> bool {
        let identite = demande
            .identite
            .as_ref()
            .is_none_or(|adresse| adresse.eq_ignore_ascii_case(&self.identite));
        identite
            && (
                self.version.checked_sub(1),
                &self.destinataires,
                &self.objet,
                &self.texte,
                &self.html,
                self.format,
            ) == (
                Some(demande.version_attendue),
                &demande.destinataires,
                &demande.objet,
                &demande.texte,
                &demande.html,
                demande.format,
            )
    }
}

/// Ligne de la liste des brouillons.
#[derive(Serialize)]
pub(crate) struct Resume {
    id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    conflit_de: Option<String>,
    version: u32,
    destinataires: Destinataires,
    objet: String,
    extrait: String,
    modifie: i64,
    depot: String,
}

/// Ce qui empêche d’enregistrer la demande.
pub(crate) enum Obstacle {
    /// Une autre version a été enregistrée depuis la lecture.
    Perime,
    Introuvable,
    /// L’identité demandée n’est pas une identité de la boîte.
    Identite,
}

pub(crate) fn lire(db: &Connection, compte: i64, id: &str) -> Result<Option<Brouillon>, Error> {
    let ligne = db
        .query_row(
            "SELECT version,identity,recipients,subject,body_text,body_html,updated_at,deposit,
                    in_reply_to,reference_ids,forwarded,origin,origin_thread,
                    CASE WHEN EXISTS(SELECT 1 FROM draft_originals WHERE account_id=?1 AND draft_id=?2) THEN 'forward-eml' ELSE kind END, conflict_of,
                    identity_name,format
             FROM drafts WHERE account_id=?1 AND id=?2 AND NOT deleted",
            params![compte, id],
            |r| {
                let origine: Option<String> = r.get(11)?;
                let genre: Option<String> = r.get(13)?;
                let fil = r.get(12)?;
                Ok((
                    [r.get::<_, String>(2)?, r.get(9)?, r.get(10)?],
                    Brouillon {
                        id: id.to_owned(),
                        conflit_de: r.get(14)?,
                        version: r.get(0)?,
                        identite: r.get(1)?,
                        nom_identite: r.get(15)?,
                        format: Format::lire(&r.get::<_, String>(16)?),
                        destinataires: Destinataires::default(),
                        objet: r.get(3)?,
                        texte: r.get(4)?,
                        html: r.get(5)?,
                        modifie: r.get(6)?,
                        depot: r.get(7)?,
                        en_reponse_a: r.get(8)?,
                        references: Vec::new(),
                        origine: origine.zip(genre).map(|(message, genre)| Origine {
                            message,
                            fil,
                            genre,
                        }),
                        pieces_reprises: Vec::new(),
                        pieces: Vec::new(),
                    },
                ))
            },
        )
        .optional()?;
    let Some(([destinataires, references, reprises], mut brouillon)) = ligne else {
        return Ok(None);
    };
    brouillon.destinataires = serde_json::from_str(&destinataires)?;
    brouillon.references = serde_json::from_str(&references)?;
    brouillon.pieces_reprises = serde_json::from_str(&reprises)?;
    brouillon.pieces = pieces::lister(db, compte, id)?;
    Ok(Some(brouillon))
}

// Début du texte, sur une ligne.
fn extrait(texte: &str) -> String {
    let ligne = texte.split_whitespace().collect::<Vec<_>>().join(" ");
    ligne.chars().take(140).collect()
}

/// Brouillons du compte, du plus récemment enregistré au plus ancien.
pub(crate) fn lister(db: &Connection, compte: i64) -> Result<Vec<Resume>, Error> {
    let mut requete = db.prepare(
        "SELECT id,version,recipients,subject,substr(body_text,1,600),updated_at,deposit,conflict_of
         FROM drafts WHERE account_id=?1 AND NOT deleted ORDER BY updated_at DESC, id LIMIT 200",
    )?;
    let lignes = requete.query_map([compte], |r| {
        Ok((
            r.get::<_, String>(2)?,
            r.get::<_, String>(4)?,
            Resume {
                id: r.get(0)?,
                conflit_de: r.get(7)?,
                version: r.get(1)?,
                destinataires: Destinataires::default(),
                objet: r.get(3)?,
                extrait: String::new(),
                modifie: r.get(5)?,
                depot: r.get(6)?,
            },
        ))
    })?;
    let mut resumes = Vec::new();
    for ligne in lignes {
        let (destinataires, texte, mut resume) = ligne?;
        resume.destinataires = serde_json::from_str(&destinataires)?;
        resume.extrait = extrait(&texte);
        resumes.push(resume);
    }
    Ok(resumes)
}

/// Crée le brouillon à la version 1, ou remplace la version que le navigateur a lue.
/// Une autre version en place n’est pas touchée.
pub(crate) fn enregistrer(
    db: &Database,
    compte: i64,
    id: &str,
    demande: &Demande,
) -> Result<Result<Brouillon, Obstacle>, Error> {
    let demandee = match &demande.identite {
        Some(adresse) => match identites::trouver(&*db.reader()?, compte, adresse)? {
            Some(identite) => Some(identite),
            None => return Ok(Err(Obstacle::Identite)),
        },
        None => None,
    };
    if let Some(source) = &demande.conflit_de {
        return super::conflits::creer(db, compte, id, source, demande, demandee.as_ref());
    }
    let mut writer = db.writer()?;
    let tx = writer.transaction()?;
    let identite = match demandee {
        Some(identite) => identite,
        None => match identites::par_defaut(&tx, compte)? {
            Some(identite) => identite,
            None => return Ok(Err(Obstacle::Introuvable)),
        },
    };
    // Une identité demandée remplace celle du brouillon. Le nom affiché n’est repris que
    // si l’adresse change : sinon le brouillon garde le nom qu’il a pris.
    tx.execute(
        "INSERT INTO drafts(account_id,id,identity,identity_name,format,recipients,subject,
             body_text,body_html)
         SELECT ?1,?2,?8,?9,?10,?4,?5,?6,?7 FROM accounts WHERE id=?1
             AND (?3=0 OR EXISTS (SELECT 1 FROM drafts WHERE account_id=?1 AND id=?2))
         ON CONFLICT(account_id,id) DO UPDATE SET version=version+1,
             recipients=excluded.recipients,subject=excluded.subject,
             body_text=excluded.body_text,body_html=excluded.body_html,format=excluded.format,
             identity=CASE WHEN ?11 THEN excluded.identity ELSE identity END,
             identity_name=CASE WHEN ?11 AND excluded.identity<>identity COLLATE NOCASE
                 THEN excluded.identity_name ELSE identity_name END,
             updated_at=unixepoch(),deposit='en_attente'
         WHERE version=?3 AND NOT deleted",
        params![
            compte,
            id,
            demande.version_attendue,
            serde_json::to_string(&demande.destinataires)?,
            demande.objet,
            demande.texte,
            demande.html,
            identite.adresse,
            identite.nom,
            demande.format.colonne(),
            demande.identite.is_some()
        ],
    )?;
    let courant = lire(&tx, compte, id)?;
    tx.commit()?;
    Ok(match courant {
        Some(brouillon) if brouillon.porte(demande) => Ok(brouillon),
        Some(_) => Err(Obstacle::Perime),
        None => Err(Obstacle::Introuvable),
    })
}

/// Crée le brouillon d’une réponse ou d’un transfert à partir de la lettre d’origine.
/// `action` est la fin de la route appelée : elle nomme le geste dans le brouillon.
/// Le rejeu de la même demande rend le brouillon déjà créé. Si l’identifiant désigne
/// un autre brouillon, rien n’est rendu et ce brouillon reste tel quel.
pub(crate) fn preparer(
    db: &Database,
    compte: i64,
    id: &str,
    (genre, action): (Genre, &str),
    (message, lieu): (&str, &Lieu),
    source: &[u8],
) -> Result<Option<Brouillon>, Error> {
    let mut writer = db.writer()?;
    let tx = writer.transaction()?;
    let liste = identites::lister(&tx, compte)?;
    let Some(identite) = liste.iter().find(|i| i.par_defaut) else {
        return Err("Boîte sans identité d’envoi.".into());
    };
    let format = identites::preferences(&tx, compte)?.format;
    let propres: Vec<String> = liste.iter().map(|i| i.adresse.clone()).collect();
    let boite = Boite {
        propres: &propres,
        signature: &identite.signature,
        format,
    };
    let prepare = reponse::preparer(genre, source, &boite)?;
    let cree = tx.execute(
        "INSERT INTO drafts(account_id,id,identity,recipients,subject,body_text,body_html,
             in_reply_to,reference_ids,forwarded,origin,origin_thread,kind,identity_name,format)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15)
         ON CONFLICT(account_id,id) DO NOTHING",
        params![
            compte,
            id,
            identite.adresse,
            serde_json::to_string(&prepare.destinataires)?,
            prepare.objet,
            prepare.texte,
            prepare.html,
            prepare.en_reponse_a,
            serde_json::to_string(&prepare.references)?,
            serde_json::to_string(&prepare.pieces)?,
            message,
            lieu.fil,
            if genre == Genre::Original {
                "forward"
            } else {
                action
            },
            identite.nom,
            format.colonne()
        ],
    )?;
    if cree == 1 && genre == Genre::Original {
        tx.execute(
            "INSERT INTO draft_originals(account_id,draft_id,source) VALUES (?1,?2,?3)",
            params![compte, id, source],
        )?;
    }
    if cree == 1 && !prepare.pieces.is_empty() && genre == Genre::Transfert {
        tx.execute(
            "INSERT INTO draft_forward_sources VALUES(?1,?2,?3)",
            params![compte, id, source],
        )?;
    }
    let brouillon = lire(&tx, compte, id)?;
    tx.commit()?;
    Ok(brouillon.filter(|brouillon| {
        brouillon
            .origine
            .as_ref()
            .is_some_and(|o| o.message == message && o.genre == action)
    }))
}

/// Abandonne le brouillon. Sa copie reste à retirer de la messagerie.
pub(crate) fn abandonner(db: &Database, compte: i64, id: &str) -> Result<bool, Error> {
    let mut writer = db.writer()?;
    let tx = writer.transaction()?;
    let abandonnes = tx.execute(
        "UPDATE drafts SET deleted=1,version=version+1,deposit='en_attente'
         WHERE account_id=?1 AND id=?2 AND NOT deleted",
        params![compte, id],
    )?;
    // Les fichiers joints partent avec le brouillon, sans attendre le retrait de sa copie.
    let fichiers = pieces::detacher(&tx, compte, id)?;
    tx.commit()?;
    for f in fichiers {
        pieces::effacer(db, &f);
    }
    Ok(abandonnes == 1)
}

/// Brouillon dont la messagerie n’a pas encore la dernière version.
pub(crate) struct Attente {
    pub id: String,
    version: u32,
    /// Dossier Brouillons annoncé par la messagerie.
    pub dossier: Option<String>,
    /// Lettre à déposer. Un brouillon abandonné n’en a plus.
    pub lettre: Option<Vec<u8>>,
}

pub(crate) fn prochain(db: &Database, compte: i64) -> Result<Option<Attente>, Error> {
    let reader = db.reader()?;
    let attendu = reader
        .query_row(
            "SELECT id,version FROM drafts WHERE account_id=?1 AND deposit='en_attente'
             ORDER BY updated_at, id LIMIT 1",
            [compte],
            |r| Ok((r.get::<_, String>(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((id, version)) = attendu else {
        return Ok(None);
    };
    let dossier = reader
        .query_row(
            "SELECT remote_path FROM folders
             WHERE account_id=?1 AND role='drafts' AND uidnext IS NOT NULL ORDER BY id LIMIT 1",
            [compte],
            |r| r.get(0),
        )
        .optional()?;
    let lettre = lire(&reader, compte, &id)?
        .map(|brouillon| {
            let original: Option<Vec<u8>> = reader
                .query_row(
                    "SELECT source FROM draft_originals WHERE account_id=?1 AND draft_id=?2",
                    params![compte, id],
                    |r| r.get(0),
                )
                .optional()?;
            lettre::composer(&brouillon, original.as_deref())
        })
        .transpose()?;
    Ok(Some(Attente {
        id,
        version,
        dossier,
        lettre,
    }))
}

/// Note l’issue du dépôt. Un enregistrement arrivé entre-temps garde le brouillon en attente.
pub(crate) fn conclure(
    db: &Database,
    compte: i64,
    attente: &Attente,
    issue: &str,
) -> Result<(), Error> {
    let writer = db.writer()?;
    // Un brouillon abandonné disparaît une fois sa copie retirée.
    writer.execute(
        "DELETE FROM drafts WHERE account_id=?1 AND id=?2 AND version=?3 AND deleted",
        params![compte, attente.id, attente.version],
    )?;
    writer.execute(
        "UPDATE drafts SET deposit=?4 WHERE account_id=?1 AND id=?2 AND version=?3",
        params![compte, attente.id, attente.version, issue],
    )?;
    Ok(())
}

pub(crate) fn comptes_en_attente(db: &Database) -> Result<Vec<i64>, Error> {
    let reader = db.reader()?;
    let mut requete =
        reader.prepare("SELECT DISTINCT account_id FROM drafts WHERE deposit='en_attente'")?;
    let comptes = requete.query_map([], |r| r.get(0))?;
    Ok(comptes.collect::<rusqlite::Result<_>>()?)
}
