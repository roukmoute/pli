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
    #[serde(skip_serializing_if = "Option::is_none")]
    photo: Option<String>,
    destinataires: serde_json::Value,
    date: i64,
    non_lu: bool,
    /// Corbeille qui contient la lettre. Le fil ne la montre que depuis cette Corbeille.
    dossier_corbeille: Option<i64>,
    /// Une lettre classée à part ne doit pas revenir dans le fil à sa relecture.
    #[serde(skip_serializing_if = "Option::is_none")]
    dossier_indesirables: Option<i64>,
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
        "SELECT printf('%d-%d-%d',folder_id,readable_messages.uidvalidity,uid),subject,
         coalesce((SELECT s.name FROM person_settings s WHERE s.account_id=?1 AND s.address=sender_address),sender_name),sender_address,
         recipients,received_at,NOT EXISTS(SELECT 1 FROM json_each(flags) WHERE lower(value)='\\seen')
         ,(SELECT mark FROM thread_marks WHERE account_id=?1 AND thread_id=?2)
         ,CASE WHEN f.role='trash' THEN f.id END
         ,(SELECT nullif(json_extract(c.card,'$.photo'),'') FROM person_addresses a JOIN person_cards c USING(account_id,owner)
           WHERE a.account_id=?1 AND a.address=sender_address)
         ,CASE WHEN f.role='junk' THEN f.id END
         FROM readable_messages JOIN folders f ON f.id=readable_messages.folder_id
         WHERE readable_messages.account_id=?1 AND thread_id=?2
         ORDER BY received_at,folder_id,readable_messages.uidvalidity,uid"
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
                photo: r.get(9)?,
                dossier_indesirables: r.get(10)?,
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
    ouvertures: BTreeMap<String, i64>,
}

pub(super) fn confirmer(
    db: &Database,
    compte: i64,
    cle: Cle,
    instant: i64,
    marquage_confirme: bool,
) -> Result<Option<Lecture>, Error> {
    let mut writer = db.writer()?;
    let tx = writer.transaction()?;
    // Une ancienne copie du navigateur peut encore dire « lu » après un passage en non lu.
    let cible = tx
        .query_row(
            "SELECT thread_id,EXISTS(SELECT 1 FROM json_each(flags) WHERE lower(value)='\\seen')
         FROM readable_messages WHERE (account_id,folder_id,uidvalidity,uid)=(?1,?2,?3,?4)",
            params![compte, cle.dossier, cle.generation, cle.uid],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?)),
        )
        .optional()?;
    let Some((fil, lu)) = cible else {
        return Ok(None);
    };
    if !lu && !marquage_confirme {
        return Ok(None);
    }
    tx.execute(
        "UPDATE messages SET opened_at=?5
         WHERE (account_id,folder_id,uidvalidity,uid)=(?1,?2,?3,?4)
           AND (opened_at IS NULL OR opened_at<?5)",
        params![compte, cle.dossier, cle.generation, cle.uid, instant],
    )?;
    if lu {
        // Sans changement de drapeau, publier aussi le nouveau rang dans le journal SSE.
        tx.execute(
            "INSERT INTO list_refresh VALUES(?1,?2)",
            params![compte, fil],
        )?;
    } else {
        super::enregistrer(&tx, compte, cle, super::LU, true)?;
    }
    let lecture = bilan(&tx, compte, fil)?;
    tx.commit()?;
    Ok(Some(lecture))
}

fn bilan(db: &Connection, compte: i64, fil: String) -> rusqlite::Result<Lecture> {
    let revision = db.query_row(
        "SELECT revision FROM account_revisions WHERE account_id=?1",
        [compte],
        |r| r.get(0),
    )?;
    let mut non_lus = BTreeMap::new();
    let mut ouvertures = BTreeMap::new();
    let mut requete = db.prepare_cached(
        "SELECT scope,unread,opened_at FROM list_threads WHERE account_id=?1 AND item=?2",
    )?;
    let mut lignes = requete.query(params![compte, fil])?;
    while let Some(ligne) = lignes.next()? {
        non_lus.insert(ligne.get(0)?, ligne.get(1)?);
        if let Some(instant) = ligne.get(2)? {
            ouvertures.insert(ligne.get(0)?, instant);
        }
    }
    Ok(Lecture {
        fil,
        revision,
        non_lus,
        ouvertures,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::TestApp;

    #[test]
    fn distingue_les_lettres_du_meme_fil_en_reception_indesirables_et_corbeille()
    -> Result<(), Error> {
        let app = TestApp::new()?;
        app.db
            .writer()?
            .execute_batch(crate::test_support::BOITES_DE_TEST)?;
        app.db.writer()?.execute_batch(
            "INSERT INTO folders(id,account_id,remote_path,role,uidvalidity,uidnext)
             VALUES (5,1,'Spam','junk',9,2),(6,1,'Trash','trash',8,2);
             INSERT INTO messages(account_id,folder_id,uidvalidity,uid,thread_id,
                 subject,received_at,recipients,flags,size,has_attachments,snippet)
             VALUES (1,1,1,3,'fil','Reçue',100,'{}','[]',5,0,''),
                    (1,5,9,1,'fil','Indésirable',200,'{}','[]',5,0,''),
                    (1,6,8,1,'fil','Jetée',300,'{}','[]',5,0,'');",
        )?;
        let entetes = fil(&app.db, 1, "fil".into())?;
        let [recue, indesirable, jetee] = entetes.as_slice() else {
            panic!("Trois lettres attendues dans le fil");
        };
        assert_eq!(recue.id, "1-1-3");
        assert!(
            serde_json::to_value(recue)
                .unwrap()
                .get("dossier_indesirables")
                .is_none()
        );
        assert_eq!(recue.dossier_corbeille, None);
        assert_eq!(indesirable.dossier_indesirables, Some(5));
        assert_eq!(indesirable.dossier_corbeille, None);
        assert_eq!(jetee.dossier_indesirables, None);
        assert_eq!(jetee.dossier_corbeille, Some(6));
        Ok(())
    }

    #[test]
    fn les_confirmations_tardives_et_les_drapeaux_respectent_la_derniere_ouverture()
    -> Result<(), Error> {
        let app = TestApp::new()?;
        app.db
            .writer()?
            .execute_batch(crate::test_support::BOITES_DE_TEST)?;
        app.db.writer()?.execute_batch(
            "INSERT INTO messages(account_id,folder_id,uidvalidity,uid,thread_id,recipients,subject,
                 received_at,flags,size,has_attachments,snippet)
             VALUES (1,1,1,3,'fil','{}','Premier',41,'[]',1,0,''),(1,1,1,4,'fil','{}','Suite',42,'[]',1,0,'');"
        )?;
        let premiere = Cle::lire("1-1-3").unwrap();
        let suite = Cle::lire("1-1-4").unwrap();
        assert!(confirmer(&app.db, 1, suite, 100_000_002, false)?.is_none());
        let partielle = confirmer(&app.db, 1, suite, 100_000_002, true)?.unwrap();
        assert!(partielle.non_lus["reception"]);
        assert!(partielle.ouvertures.is_empty());
        let complete = confirmer(&app.db, 1, premiere, 100_000_001, true)?.unwrap();
        assert!(!complete.non_lus["reception"]);
        assert_eq!(complete.ouvertures["reception"], 100_000_002);
        let relue = confirmer(&app.db, 1, premiere, 100_000_003, false)?.unwrap();
        assert_eq!(relue.ouvertures["reception"], 100_000_003);
        let app = app.reopen()?;
        let db = app.db.writer()?;
        super::super::enregistrer(&db, 1, premiere, r"\Flagged", true)?;
        let rang = || {
            db.query_row(
                "SELECT ordered_at FROM list_threads WHERE scope='reception'",
                [],
                |r| r.get::<_, i64>(0),
            )
        };
        assert_eq!(rang()?, 100_000_003);
        super::super::enregistrer(&db, 1, suite, super::super::LU, false)?;
        assert_eq!(rang()?, 42_000_000);
        db.execute_batch("UPDATE messages SET own_destination='flux' WHERE account_id=1;")?;
        super::super::enregistrer(&db, 1, suite, super::super::LU, true)?;
        let flux: i64 = db.query_row(
            "SELECT ordered_at FROM list_threads WHERE scope='flux'",
            [],
            |r| r.get(0),
        )?;
        assert_eq!(flux, 42_000_000);
        Ok(())
    }

    #[test]
    fn une_lettre_disparue_pendant_le_telechargement_ne_remplit_pas_le_cache() -> Result<(), Error>
    {
        let app = TestApp::new()?;
        let cle = Cle::lire("1-2-3").unwrap();
        let (contenu, images, texte) =
            super::super::rendu::analyser(b"Subject: Exemple\r\n\r\nTexte")?;
        assert!(!conserver(&app.db, 1, cle, &contenu, &images, &texte)?);
        assert!(confirmer(&app.db, 1, cle, 0, true)?.is_none());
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
