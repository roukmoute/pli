use rusqlite::{Connection, params};
use serde::Serialize;

use super::discovery::{Discovery, display_path};
use crate::Error;

// Une nouvelle génération d’un dossier qui garde des lettres se reconstruit à part :
// le dossier montre l’ancienne jusqu’à la bascule.
const RECONSTRUIRE: &str = "folders.uidvalidity IS NOT NULL AND excluded.uidvalidity IS NOT NULL
    AND folders.uidvalidity!=excluded.uidvalidity AND EXISTS (SELECT 1 FROM messages m
        WHERE m.folder_id=folders.id AND m.uidvalidity=folders.uidvalidity)";

pub(super) fn save(db: &mut Connection, account: i64, discovery: &Discovery) -> Result<(), Error> {
    let tx = db.transaction()?;
    let mut paths = Vec::with_capacity(discovery.folders.len());
    for folder in &discovery.folders {
        paths.push(&folder.remote_path);
        tx.prepare_cached(&format!(
            "INSERT INTO folders(account_id, remote_path, delimiter, role, uidvalidity, uidnext)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(account_id, remote_path) DO UPDATE SET delimiter=excluded.delimiter,
               role=excluded.role,
               modseq=CASE WHEN coalesce(folders.rebuild_uidvalidity,folders.uidvalidity)
                   IS excluded.uidvalidity THEN folders.modseq END,
               rebuild_uidvalidity=CASE WHEN {RECONSTRUIRE} THEN excluded.uidvalidity END,
               rebuild_uidnext=CASE WHEN {RECONSTRUIRE} THEN excluded.uidnext END,
               uidvalidity=CASE WHEN {RECONSTRUIRE} THEN folders.uidvalidity
                   ELSE excluded.uidvalidity END,
               uidnext=CASE WHEN {RECONSTRUIRE} THEN folders.uidnext ELSE excluded.uidnext END"
        ))?
        .execute(params![
            account,
            folder.remote_path,
            folder.delimiter,
            folder.role,
            folder.uids.map(|u| u.validity),
            folder.uids.map(|u| u.next)
        ])?;
    }
    tx.execute(
        "DELETE FROM folders WHERE account_id=?1 AND remote_path NOT IN (SELECT value FROM json_each(?2))",
        params![account, serde_json::to_string(&paths)?],
    )?;
    // Une Réception sans lettre connue change de génération sans reconstruction : son
    // courrier présent précède le repère, comme au rattachement.
    tx.execute(
        "UPDATE inbox_markers SET uidvalidity=f.uidvalidity,uidnext=f.uidnext FROM folders f
         WHERE inbox_markers.account_id=?1 AND f.account_id=?1 AND f.role='inbox'
           AND f.rebuild_uidvalidity IS NULL AND f.uidvalidity IS NOT inbox_markers.uidvalidity",
        [account],
    )?;
    tx.execute(
        "INSERT INTO inbox_markers(account_id, uidvalidity, uidnext) VALUES (?1, ?2, ?3)
         ON CONFLICT(account_id) DO NOTHING",
        params![account, discovery.inbox.validity, discovery.inbox.next],
    )?;
    tx.commit()?;
    Ok(())
}

#[derive(Serialize)]
pub(crate) struct FolderView {
    id: i64,
    path: String,
    delimiter: Option<String>,
    role: Option<String>,
    hidden: bool,
    selectable: bool,
}

// Un seul dossier porte le rôle des archives : celui qui les reçoit.
pub(super) fn folders(db: &Connection, account: i64) -> rusqlite::Result<Vec<FolderView>> {
    db.prepare(
        "SELECT f.id, f.remote_path, f.delimiter, r.role, f.hidden, f.uidvalidity IS NOT NULL
         FROM folders f JOIN folder_roles r ON r.folder_id=f.id
         WHERE f.account_id=?1 ORDER BY f.remote_path",
    )?
    .query_map([account], |row| {
        Ok(FolderView {
            id: row.get(0)?,
            path: display_path(row.get_ref(1)?.as_str()?),
            delimiter: row.get(2)?,
            role: row.get(3)?,
            hidden: row.get(4)?,
            selectable: row.get(5)?,
        })
    })?
    .collect()
}

/// Retient le dossier personnel qui recevra les archives du compte.
/// Rend faux si ce dossier n’est pas un dossier personnel ouvrable de ce compte.
pub(super) fn choose_archive(db: &Connection, account: i64, folder: i64) -> rusqlite::Result<bool> {
    let chosen = db.execute(
        "INSERT INTO archive_choices(account_id, folder_id)
         SELECT account_id, id FROM folders
         WHERE account_id=?1 AND id=?2 AND role IS NULL AND uidvalidity IS NOT NULL
         ON CONFLICT(account_id) DO UPDATE SET folder_id=excluded.folder_id",
        params![account, folder],
    )?;
    Ok(chosen > 0)
}

/// Garde leur identifiant au dossier renommé et à ses sous-dossiers.
/// Un chemin d’arrivée déjà connu reste en place : la découverte tranche ensuite.
pub(super) fn rename(
    db: &Connection,
    account: i64,
    old: &str,
    new: &str,
    delimiter: Option<&str>,
) -> rusqlite::Result<()> {
    db.execute(
        "UPDATE OR IGNORE folders SET remote_path=?3 || substr(remote_path,length(?2)+1)
         WHERE account_id=?1
           AND (remote_path=?2 OR substr(remote_path,1,length(?2)+length(?4))=?2 || ?4)",
        params![account, old, new, delimiter],
    )?;
    Ok(())
}

/// Masque ou réaffiche un dossier du compte. Ce réglage ne quitte pas le webmail.
pub(super) fn hide(
    db: &Connection,
    account: i64,
    folder: i64,
    hidden: bool,
) -> rusqlite::Result<()> {
    db.execute(
        "UPDATE folders SET hidden=?3 WHERE (account_id,id)=(?1,?2)",
        params![account, folder, hidden],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        sync::{
            discovery::{Folder, Uids},
            messages::mailboxes,
        },
        test_support::{BOITES_DE_TEST, TestApp},
    };
    use std::num::NonZeroU32;

    fn uids(validity: u32, next: u32) -> Uids {
        Uids {
            validity: NonZeroU32::new(validity).unwrap(),
            next: NonZeroU32::new(next).unwrap(),
        }
    }

    fn decouverte(inbox: (u32, u32), atelier: (u32, u32)) -> Discovery {
        let dossier = |chemin: &str, role, (validity, next)| Folder {
            remote_path: chemin.into(),
            delimiter: Some("/".into()),
            role,
            uids: Some(uids(validity, next)),
        };
        Discovery {
            idle: true,
            condstore: false,
            inbox: uids(inbox.0, inbox.1),
            folders: vec![
                dossier("INBOX", Some("inbox"), inbox),
                dossier("Atelier", None, atelier),
            ],
        }
    }

    fn etat(app: &TestApp) -> Result<Vec<String>, Error> {
        let db = app.db.reader()?;
        let mut requete = db.prepare(
            "SELECT remote_path||':'||uidvalidity||'/'||uidnext||':'||coalesce(rebuild_uidvalidity,'-')
                ||'/'||coalesce(rebuild_uidnext,'-')||':'||coalesce(modseq,'-')
             FROM folders WHERE account_id=1
             UNION ALL SELECT 'repère:'||uidvalidity||'/'||uidnext FROM inbox_markers WHERE account_id=1",
        )?;
        Ok(requete
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?)
    }

    #[test]
    fn une_nouvelle_generation_d_un_dossier_garni_se_reconstruit_a_part() -> Result<(), Error> {
        let app = TestApp::new()?;
        app.db.writer()?.execute_batch(&format!(
            "{BOITES_DE_TEST}
             INSERT INTO messages(account_id,folder_id,uidvalidity,uid,recipients,subject,
                received_at,flags,size,has_attachments,snippet,thread_id)
             VALUES(1,2,1,1,'{{}}','Lettre',0,'[]',0,0,'','fil');
             UPDATE folders SET modseq=5 WHERE account_id=1;"
        ))?;
        save(&mut *app.db.writer()?, 1, &decouverte((1, 10), (2, 4)))?;
        assert_eq!(
            etat(&app)?,
            ["INBOX:1/10:-/-:5", "Atelier:1/1:2/4:-", "repère:1/10"]
        );
        let boites = mailboxes(&*app.db.reader()?, 1)?;
        let resume: Vec<_> = boites
            .iter()
            .map(|b| (b.path.as_str(), b.validity, b.next, b.reconstruction))
            .collect();
        assert_eq!(resume, [("Atelier", 2, 4, true), ("INBOX", 1, 10, false)]);
        // La même génération poursuit la reconstruction et garde son MODSEQ.
        app.db
            .writer()?
            .execute_batch("UPDATE folders SET modseq=8 WHERE id=2")?;
        save(&mut *app.db.writer()?, 1, &decouverte((1, 10), (2, 5)))?;
        assert_eq!(
            etat(&app)?,
            ["INBOX:1/10:-/-:5", "Atelier:1/1:2/5:8", "repère:1/10"]
        );
        // Revenue à la génération montrée, la messagerie annule la reconstruction.
        save(&mut *app.db.writer()?, 1, &decouverte((1, 10), (1, 2)))?;
        assert_eq!(
            etat(&app)?,
            ["INBOX:1/10:-/-:5", "Atelier:1/2:-/-:-", "repère:1/10"]
        );
        Ok(())
    }

    #[test]
    fn une_reception_sans_lettre_connue_change_de_generation_avec_son_repere() -> Result<(), Error>
    {
        let app = TestApp::new()?;
        app.db.writer()?.execute_batch(BOITES_DE_TEST)?;
        save(&mut *app.db.writer()?, 1, &decouverte((3, 7), (1, 1)))?;
        assert_eq!(
            etat(&app)?,
            ["INBOX:3/7:-/-:-", "Atelier:1/1:-/-:-", "repère:3/7"]
        );
        let reception = mailboxes(&*app.db.reader()?, 1)?.remove(0);
        assert_eq!(reception.screen_from, Some(7));
        Ok(())
    }
}
