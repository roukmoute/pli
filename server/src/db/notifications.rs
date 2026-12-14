use rusqlite::Connection;
use std::{
    collections::BTreeSet,
    ops::{Deref, DerefMut},
    sync::{Arc, Mutex, MutexGuard},
};
use tokio::sync::broadcast;

pub(super) struct Notifications {
    comptes: Arc<Mutex<BTreeSet<i64>>>,
    signal: broadcast::Sender<i64>,
}

impl Notifications {
    pub(super) fn suivre(connexion: &Connection) -> rusqlite::Result<Self> {
        let comptes = Arc::new(Mutex::new(BTreeSet::new()));
        let ecritures = Arc::clone(&comptes);
        connexion.update_hook(Some(move |_, _: &str, table: &str, id: i64| {
            if table == "account_revisions" {
                ecritures.lock().expect("collecte des révisions").insert(id);
            }
        }))?;
        Ok(Self {
            comptes,
            signal: broadcast::channel(128).0,
        })
    }

    pub(super) fn ecouter(&self) -> broadcast::Receiver<i64> {
        self.signal.subscribe()
    }

    pub(super) fn annoncer(&self, compte: i64) {
        let _ = self.signal.send(compte);
    }

    pub(super) fn ecriture<'a>(&'a self, garde: MutexGuard<'a, Connection>) -> Ecriture<'a> {
        Ecriture {
            garde,
            notifications: self,
        }
    }
}

/// La transaction qui emprunte cette garde se termine avant sa libération.
/// Les lecteurs relèvent la révision effectivement validée, y compris après un rollback.
pub struct Ecriture<'a> {
    garde: MutexGuard<'a, Connection>,
    notifications: &'a Notifications,
}

impl Deref for Ecriture<'_> {
    type Target = Connection;
    fn deref(&self) -> &Connection {
        &self.garde
    }
}
impl DerefMut for Ecriture<'_> {
    fn deref_mut(&mut self) -> &mut Connection {
        &mut self.garde
    }
}
impl Drop for Ecriture<'_> {
    fn drop(&mut self) {
        let mut comptes = self
            .notifications
            .comptes
            .lock()
            .expect("collecte des révisions");
        for compte in std::mem::take(&mut *comptes) {
            let _ = self.notifications.signal.send(compte);
        }
    }
}
