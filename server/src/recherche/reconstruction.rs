//! Reconstruction de l’index de recherche d’un compte, demandée par l’administration.
//!
//! Chaque lettre retrouve ses champs d’en-tête relus dans `messages` et garde le texte de
//! son corps déjà indexé, que seule la messagerie pourrait rendre de nouveau. Les lots sont
//! courts : entre deux lots, l’écriture revient aux autres tâches, et la lecture de la boîte
//! comme la recherche continuent sur l’index en place.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};

use rusqlite::{Connection, params};
use serde::Serialize;
use tokio::task::spawn_blocking;

use crate::{Error, db::Database, horloge::maintenant};

/// Lettres réécrites par transaction.
const LOT: i64 = 100;
/// Pause entre deux lots, qui laisse passer les autres écritures.
const PAUSE: Duration = Duration::from_millis(20);

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "etat", rename_all = "snake_case")]
pub(crate) enum Avancement {
    EnCours { faites: i64, total: i64 },
    Terminee { lettres: i64, fin: i64 },
    Echouee { fin: i64 },
}

/// Reconstructions demandées depuis le démarrage, par compte.
#[derive(Clone, Default)]
pub(crate) struct Reconstructions(Arc<Mutex<HashMap<i64, Avancement>>>);

impl Reconstructions {
    pub(crate) fn lire(&self, compte: i64) -> Option<Avancement> {
        self.0.lock().ok()?.get(&compte).cloned()
    }

    fn noter(&self, compte: i64, avancement: Avancement) {
        if let Ok(mut comptes) = self.0.lock() {
            comptes.insert(compte, avancement);
        }
    }

    /// Lance la reconstruction du compte, sauf si elle tourne déjà.
    pub(crate) fn lancer(&self, db: Arc<Database>, compte: i64) -> bool {
        {
            let Ok(mut comptes) = self.0.lock() else {
                return false;
            };
            if matches!(comptes.get(&compte), Some(Avancement::EnCours { .. })) {
                return false;
            }
            comptes.insert(
                compte,
                Avancement::EnCours {
                    faites: 0,
                    total: 0,
                },
            );
        }
        let suivi = self.clone();
        tokio::spawn(async move {
            let fin = match reconstruire(&db, compte, &suivi).await {
                Ok(lettres) => Avancement::Terminee {
                    lettres,
                    fin: maintenant(),
                },
                Err(erreur) => {
                    tracing::warn!(account_id = compte, %erreur, "Reconstruction de l’index interrompue");
                    Avancement::Echouee { fin: maintenant() }
                }
            };
            suivi.noter(compte, fin);
        });
        true
    }
}

async fn reconstruire(
    db: &Arc<Database>,
    compte: i64,
    suivi: &Reconstructions,
) -> Result<i64, Error> {
    let total = {
        let db = db.clone();
        spawn_blocking(move || -> Result<i64, Error> {
            Ok(db.reader()?.query_row(
                "SELECT count(*) FROM messages WHERE account_id=?1",
                [compte],
                |r| r.get(0),
            )?)
        })
        .await??
    };
    let (mut curseur, mut faites) = (0, 0);
    loop {
        suivi.noter(compte, Avancement::EnCours { faites, total });
        let db = db.clone();
        let lot = spawn_blocking(move || -> Result<_, Error> {
            Ok(reecrire_lot(&*db.writer()?, compte, curseur)?)
        })
        .await??;
        let Some((dernier, nombre)) = lot else {
            break;
        };
        curseur = dernier;
        faites += nombre;
        tokio::time::sleep(PAUSE).await;
    }
    let db = db.clone();
    spawn_blocking(move || -> Result<(), Error> {
        retirer_orphelines(&*db.writer()?, compte)?;
        Ok(())
    })
    .await??;
    Ok(total)
}

/// Réécrit les lettres du compte qui suivent `curseur`. Rend la dernière traitée et leur
/// nombre, ou rien quand toutes l’ont été.
fn reecrire_lot(
    db: &Connection,
    compte: i64,
    curseur: i64,
) -> rusqlite::Result<Option<(i64, i64)>> {
    let tx = db.unchecked_transaction()?;
    let lettres: Vec<(i64, String)> = tx
        .prepare(
            "SELECT m.rowid, coalesce((SELECT body FROM message_search WHERE rowid=m.rowid),'')
             FROM messages m WHERE m.account_id=?1 AND m.rowid>?2 ORDER BY m.rowid LIMIT ?3",
        )?
        .query_map(params![compte, curseur, LOT], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })?
        .collect::<rusqlite::Result<_>>()?;
    for (rowid, corps) in &lettres {
        tx.execute("DELETE FROM message_search WHERE rowid=?1", [rowid])?;
        tx.execute(
            "INSERT INTO message_search(rowid,account,subject,sender,recipients,body,attachments)
             SELECT rowid,account,subject,sender,recipients,?2,attachments
             FROM message_search_source WHERE rowid=?1",
            params![rowid, corps],
        )?;
    }
    tx.commit()?;
    Ok(lettres
        .last()
        .map(|(rowid, _)| (*rowid, lettres.len() as i64)))
}

/// Une entrée du compte sans lettre correspondante quitte l’index.
fn retirer_orphelines(db: &Connection, compte: i64) -> rusqlite::Result<usize> {
    db.execute(
        "DELETE FROM message_search WHERE rowid IN (
            SELECT rowid FROM message_search WHERE account=?1
            EXCEPT SELECT rowid FROM messages WHERE account_id=?1)",
        [compte],
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{BOITES_DE_TEST, TestApp, tenir_l_ecriture};

    #[tokio::test]
    async fn note_l_avancement_des_le_lancement_puis_le_total_avant_le_premier_lot()
    -> Result<(), Error> {
        let app = TestApp::new()?;
        app.db.writer()?.execute_batch(&format!(
            "{BOITES_DE_TEST}
            INSERT INTO messages(account_id,folder_id,uidvalidity,uid,thread_id,subject,
                received_at,recipients,flags,size,has_attachments,snippet) VALUES
                (1,1,1,3,'1/fil','Premier',100,'{{}}','[]',5,0,''),
                (1,1,1,4,'1/fil','Second',101,'{{}}','[]',5,0,'');"
        ))?;
        let suivi = Reconstructions::default();
        let liberer = tenir_l_ecriture(&app.db)?;
        assert!(suivi.lancer(app.db.clone(), 1));
        // La tâche lancée n’a pas encore tourné : l’avancement est déjà noté, sans total.
        assert_eq!(
            suivi.lire(1),
            Some(Avancement::EnCours {
                faites: 0,
                total: 0
            })
        );
        // Le total compté, la reconstruction attend l’écriture avant son premier lot.
        let avant_le_premier_lot = Some(Avancement::EnCours {
            faites: 0,
            total: 2,
        });
        tokio::time::timeout(Duration::from_secs(30), async {
            while suivi.lire(1) != avant_le_premier_lot {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await?;
        liberer()?;
        let fin = tokio::time::timeout(Duration::from_secs(30), async {
            loop {
                match suivi.lire(1) {
                    Some(Avancement::EnCours { .. }) => {
                        tokio::time::sleep(Duration::from_millis(5)).await;
                    }
                    autre => return autre,
                }
            }
        })
        .await?;
        assert!(
            matches!(fin, Some(Avancement::Terminee { lettres: 2, .. })),
            "{fin:?}"
        );
        Ok(())
    }
}
