use std::collections::BTreeMap;

use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use super::rendu::{Contenu, ImageMime, Piece, VERSION};
use crate::{Error, db::Database};

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) struct Cle {
    pub dossier: i64,
    pub generation: u32,
    pub uid: u32,
}

impl Cle {
    pub fn lire(id: &str) -> Option<Self> {
        let (dossier, fin) = id.split_once('-')?;
        let (generation, uid) = fin.split_once('-')?;
        Some(Self {
            dossier: dossier.parse().ok()?,
            generation: generation.parse().ok()?,
            uid: uid.parse().ok()?,
        })
    }
}

#[derive(Serialize)]
pub(super) struct Entete {
    id: String,
    objet: String,
    nom: Option<String>,
    adresse: Option<String>,
    destinataires: serde_json::Value,
    date: i64,
    non_lu: bool,
    /// Corbeille qui contient la lettre. Le fil ne la montre que depuis cette Corbeille.
    dossier_corbeille: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pile: Option<String>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    brouillons: BTreeMap<String, String>,
}

// Une commande reprend le brouillon le plus récemment modifié pour cette lettre.
// La citation préparée à l’ouverture ne constitue pas à elle seule une saisie.
fn brouillons_du_fil(
    db: &Connection,
    compte: i64,
    fil: &str,
) -> Result<BTreeMap<String, BTreeMap<String, String>>, Error> {
    let mut query = db.prepare_cached(
        "SELECT d.origin, CASE WHEN o.draft_id IS NULL THEN d.kind ELSE 'forward-eml' END, d.id
         FROM readable_messages m JOIN drafts d INDEXED BY drafts_by_origin ON d.account_id=m.account_id
          AND d.origin=printf('%d-%d-%d',m.folder_id,m.uidvalidity,m.uid)
         LEFT JOIN draft_originals o ON (o.account_id,o.draft_id)=(d.account_id,d.id)
         WHERE m.account_id=?1 AND m.thread_id=?2 AND NOT d.deleted
          AND (d.version>1 OR d.conflict_of IS NOT NULL OR EXISTS(
              SELECT 1 FROM draft_attachments a WHERE (a.account_id,a.draft_id)=(d.account_id,d.id)))
         ORDER BY d.updated_at,d.id",
    )?;
    let mut lignes = query.query(params![compte, fil])?;
    let mut par_lettre = BTreeMap::<_, BTreeMap<_, _>>::new();
    while let Some(ligne) = lignes.next()? {
        par_lettre
            .entry(ligne.get(0)?)
            .or_default()
            .insert(ligne.get(1)?, ligne.get(2)?);
    }
    Ok(par_lettre)
}

pub(super) fn fil(db: &Database, compte: i64, id: String) -> Result<Vec<Entete>, Error> {
    let reader = db.reader()?;
    let mut brouillons = brouillons_du_fil(&reader, compte, &id)?;
    let mut query = reader.prepare_cached(
        "SELECT printf('%d-%d-%d',folder_id,uidvalidity,uid),subject,sender_name,sender_address,
         recipients,received_at,NOT EXISTS(SELECT 1 FROM json_each(flags) WHERE lower(value)='\\seen')
         ,(SELECT mark FROM thread_marks WHERE account_id=?1 AND thread_id=?2)
         ,(SELECT f.id FROM folders f WHERE f.id=readable_messages.folder_id AND f.role='trash')
         FROM readable_messages WHERE account_id=?1 AND thread_id=?2
         ORDER BY received_at,folder_id,uidvalidity,uid"
    )?;
    let entetes = query
        .query_map(params![compte, id], |r| {
            let recipients: String = r.get(4)?;
            let destinataires = serde_json::from_str(&recipients).map_err(|e| {
                rusqlite::Error::FromSqlConversionFailure(
                    4,
                    rusqlite::types::Type::Text,
                    Box::new(e),
                )
            })?;
            let id: String = r.get(0)?;
            Ok(Entete {
                brouillons: brouillons.remove(&id).unwrap_or_default(),
                id,
                objet: r.get(1)?,
                nom: r.get(2)?,
                adresse: r.get(3)?,
                destinataires,
                date: r.get(5)?,
                non_lu: r.get(6)?,
                pile: r.get(7)?,
                dossier_corbeille: r.get(8)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(entetes)
}

pub(super) struct Cible {
    pub chemin: String,
    /// Taille de la lettre sur la messagerie, pièces comprises.
    pub taille: i64,
    pub contenu: Option<Contenu>,
}

pub(super) fn cible(db: &Database, compte: i64, cle: Cle) -> Result<Option<Cible>, Error> {
    let reader = db.reader()?;
    let row: Option<(String, i64, Option<String>)> = reader.query_row(
        "SELECT m.remote_path,m.size,b.content FROM previewable_messages m LEFT JOIN message_bodies b
         ON (b.account_id,b.folder_id,b.uidvalidity,b.uid)=(m.account_id,m.folder_id,m.uidvalidity,m.uid) AND b.render_version=?5
         WHERE (m.account_id,m.folder_id,m.uidvalidity,m.uid)=(?1,?2,?3,?4)",
        params![compte, cle.dossier, cle.generation, cle.uid, VERSION],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )
    .optional()?;
    row.map(|(chemin, taille, content)| {
        Ok(Cible {
            chemin,
            taille,
            contenu: content.map(|s| serde_json::from_str(&s)).transpose()?,
        })
    })
    .transpose()
}

/// Dossier d’une lettre du compte et sa pièce, telle que le dernier rendu l’a relevée.
pub(super) fn piece(
    db: &Database,
    compte: i64,
    cle: Cle,
    partie: &str,
) -> Result<Option<(String, Piece)>, Error> {
    let Some(Cible {
        chemin, contenu, ..
    }) = cible(db, compte, cle)?
    else {
        return Ok(None);
    };
    Ok(contenu
        .and_then(|c| c.pieces.into_iter().find(|p| p.partie == partie))
        .map(|p| (chemin, p)))
}

/// Dossier de la messagerie et fil d’une lettre lisible.
pub(crate) struct Lieu {
    pub chemin: String,
    pub fil: String,
}

pub(crate) fn situer(conn: &Connection, compte: i64, cle: Cle) -> rusqlite::Result<Option<Lieu>> {
    conn.query_row(
        "SELECT remote_path,thread_id FROM readable_messages WHERE (account_id,folder_id,uidvalidity,uid)=(?1,?2,?3,?4)",
        params![compte, cle.dossier, cle.generation, cle.uid],
        |r| {
            Ok(Lieu {
                chemin: r.get(0)?,
                fil: r.get(1)?,
            })
        },
    )
    .optional()
}

pub(super) fn chemin(conn: &Connection, compte: i64, cle: Cle) -> rusqlite::Result<Option<String>> {
    conn.query_row(
        "SELECT remote_path FROM readable_messages WHERE (account_id,folder_id,uidvalidity,uid)=(?1,?2,?3,?4)",
        params![compte, cle.dossier, cle.generation, cle.uid],
        |r| r.get(0),
    ).optional()
}

/// Garde le rendu de la lettre et verse son texte dans l’index de recherche, à la ligne
/// que la lettre y a depuis son import.
pub(super) fn conserver(
    db: &Database,
    compte: i64,
    cle: Cle,
    contenu: &Contenu,
    images: &[ImageMime],
    texte: &str,
) -> Result<bool, Error> {
    let mut writer = db.writer()?;
    let tx = writer.transaction()?;
    // La lettre est toujours là : lisible, ou en attente de tri pour son aperçu.
    let presente: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM previewable_messages
         WHERE (account_id,folder_id,uidvalidity,uid)=(?1,?2,?3,?4))",
        params![compte, cle.dossier, cle.generation, cle.uid],
        |r| r.get(0),
    )?;
    if !presente {
        return Ok(false);
    }
    tx.execute(
        "INSERT OR REPLACE INTO message_bodies VALUES (?1,?2,?3,?4,?5,?6)",
        params![
            compte,
            cle.dossier,
            cle.generation,
            cle.uid,
            VERSION,
            serde_json::to_string(contenu)?
        ],
    )?;
    tx.execute(
        "UPDATE message_search SET body=?5 WHERE rowid=(SELECT rowid FROM messages
         WHERE (account_id,folder_id,uidvalidity,uid)=(?1,?2,?3,?4))",
        params![compte, cle.dossier, cle.generation, cle.uid, texte],
    )?;
    {
        let mut insert =
            tx.prepare_cached("INSERT INTO message_images VALUES (?1,?2,?3,?4,?5,?6,?7)")?;
        for image in images {
            insert.execute(params![
                compte,
                cle.dossier,
                cle.generation,
                cle.uid,
                image.partie,
                image.mime,
                image.octets
            ])?;
        }
    }
    tx.commit()?;
    Ok(true)
}

pub(super) fn image(
    db: &Database,
    compte: i64,
    cle: Cle,
    partie: u32,
) -> Result<Option<(String, Vec<u8>)>, Error> {
    Ok(db.reader()?.query_row(
        "SELECT mime,bytes FROM previewable_messages JOIN message_bodies USING(account_id,folder_id,uidvalidity,uid)
         JOIN message_images USING(account_id,folder_id,uidvalidity,uid)
         WHERE (account_id,folder_id,uidvalidity,uid,part,render_version)=(?1,?2,?3,?4,?5,?6)",
        params![compte, cle.dossier, cle.generation, cle.uid, partie, VERSION],
        |r| Ok((r.get(0)?, r.get(1)?)),
    ).optional()?)
}

#[derive(Serialize)]
pub(super) struct Lecture {
    fil: String,
    revision: i64,
    non_lus: BTreeMap<String, bool>,
}

pub(super) fn confirmer(db: &Database, compte: i64, cle: Cle) -> Result<Option<Lecture>, Error> {
    let mut writer = db.writer()?;
    let tx = writer.transaction()?;
    let key = params![compte, cle.dossier, cle.generation, cle.uid];
    let fil: Option<String> = tx.query_row(
        "SELECT thread_id FROM readable_messages WHERE (account_id,folder_id,uidvalidity,uid)=(?1,?2,?3,?4)",
        key,
        |r| r.get(0),
    ).optional()?;
    let Some(fil) = fil else { return Ok(None) };
    super::enregistrer(&tx, compte, cle, super::LU, true)?;
    let revision = tx.query_row(
        "SELECT revision FROM account_revisions WHERE account_id=?1",
        [compte],
        |r| r.get(0),
    )?;
    let non_lus = tx
        .prepare_cached("SELECT scope,unread FROM list_threads WHERE account_id=?1 AND item=?2")?
        .query_map(params![compte, fil], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    tx.commit()?;
    Ok(Some(Lecture {
        fil,
        revision,
        non_lus,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TestApp;

    #[test]
    fn une_lettre_disparue_pendant_le_telechargement_ne_remplit_pas_le_cache() -> Result<(), Error>
    {
        let app = TestApp::new()?;
        let cle = Cle::lire("1-2-3").unwrap();
        let (contenu, images, texte) =
            super::super::rendu::analyser(b"Subject: Exemple\r\n\r\nTexte")?;
        assert!(!conserver(&app.db, 1, cle, &contenu, &images, &texte)?);
        assert!(confirmer(&app.db, 1, cle)?.is_none());
        assert!(Cle::lire("inconnu").is_none());
        Ok(())
    }

    #[test]
    fn le_corps_d_une_lettre_en_attente_se_garde_pour_son_apercu_sans_la_rendre_lisible()
    -> Result<(), Error> {
        let app = TestApp::new()?;
        app.db.writer()?.execute_batch(
            "INSERT INTO server_profiles(id,name,imap_host,imap_port,imap_tls,smtp_host,smtp_port,smtp_tls,domains,active,local_test) VALUES(1,'Banc','127.0.0.1',993,'implicit','127.0.0.1',465,'implicit','[]',1,1);
             INSERT INTO users VALUES(1);
             INSERT INTO accounts VALUES(1,1,'alice@recette.test',1,x'');
             INSERT INTO folders(id,account_id,remote_path,role,uidvalidity,uidnext) VALUES (1,1,'INBOX','inbox',1,9);
             INSERT INTO inbox_markers VALUES(1,1,9);
             INSERT INTO sender_decisions(account_id,address) VALUES(1,'jardin@recette.test');
             INSERT INTO messages(account_id,folder_id,uidvalidity,uid,thread_id,sender_address,recipients,
                 subject,received_at,flags,size,has_attachments,snippet)
             VALUES (1,1,1,10,'semis','jardin@recette.test','{}','Semis',1,'[]',1,0,'');",
        )?;
        let cle = Cle::lire("1-1-10").unwrap();
        // En attente de tri, la lettre ne s’ouvre pas…
        assert!(chemin(&*app.db.reader()?, 1, cle)?.is_none());
        // …mais son corps se garde pour son aperçu.
        let (contenu, images, texte) =
            super::super::rendu::analyser(b"Subject: Semis\r\n\r\nPrintemps")?;
        assert!(conserver(&app.db, 1, cle, &contenu, &images, &texte)?);
        assert!(cible(&app.db, 1, cle)?.is_some_and(|c| c.contenu.is_some()));
        Ok(())
    }

    #[test]
    fn le_rendu_verse_son_texte_dans_la_ligne_de_sa_lettre() -> Result<(), Error> {
        let app = TestApp::new()?;
        app.db.writer()?.execute_batch(
            "INSERT INTO server_profiles(id,name,imap_host,imap_port,imap_tls,smtp_host,smtp_port,smtp_tls,domains,active,local_test) VALUES(1,'Banc','127.0.0.1',993,'implicit','127.0.0.1',465,'implicit','[]',1,1);
             INSERT INTO users VALUES(1);
             INSERT INTO accounts VALUES(1,1,'alice@recette.test',1,x'');
             INSERT INTO folders(id,account_id,remote_path,role,uidvalidity,uidnext) VALUES (1,1,'INBOX','inbox',1,9);
             INSERT INTO inbox_markers VALUES(1,1,9);
             INSERT INTO messages(account_id,folder_id,uidvalidity,uid,thread_id,recipients,subject,
                 received_at,flags,size,has_attachments,snippet)
             VALUES (1,1,1,3,'fil','{}','Exemple',1,'[]',1,0,''),(1,1,1,4,'fil','{}','Autre',2,'[]',1,0,'');",
        )?;
        let textes = || -> rusqlite::Result<Vec<String>> {
            app.db
                .reader()
                .unwrap()
                .prepare("SELECT body FROM message_search ORDER BY rowid")?
                .query_map([], |r| r.get(0))?
                .collect()
        };
        let cle = Cle::lire("1-1-3").unwrap();
        for (lettre, attendu) in [("Tondeuse", "Tondeuse"), ("Taille-haie", "Taille-haie")] {
            let source = format!("Subject: Exemple\r\n\r\n{lettre}");
            let (contenu, images, texte) = super::super::rendu::analyser(source.as_bytes())?;
            assert!(conserver(&app.db, 1, cle, &contenu, &images, &texte)?);
            // Un nouveau rendu remplace le texte sans ajouter de ligne.
            assert_eq!(textes()?, [attendu, ""]);
        }
        Ok(())
    }
}
