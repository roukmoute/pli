mod discovery;
mod dossiers;
mod etat;
pub(crate) use dossiers::router as dossiers;
#[cfg(test)]
pub(crate) use etat::Panne;
pub(crate) use etat::{Erreur, EtatCompte, Registre};
mod anonaddy;
mod header;
mod imap;
mod import;
mod lecture;
pub(crate) use imap::Jeton;
pub(crate) use lecture::{DossierEnLigne, Lecteur, tester_relais};
pub(crate) mod familles;
mod messages;
mod noms;
mod preview;
mod priorites;
pub(crate) use priorites::{Priorite, Tour};
mod reconstruction;
#[cfg(test)]
pub(crate) use reconstruction::basculer;
mod store;

use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};

use axum::{
    Json,
    extract::{State, rejection::JsonRejection},
    http::StatusCode,
};
use ring::aead::LessSafeKey;
use serde::{Deserialize, Serialize};
use tokio::{
    sync::{mpsc, oneshot},
    task::{JoinHandle, spawn_blocking},
    time::timeout,
};

use crate::{
    Error,
    admin::{self, ImapSession, LoginFailure},
    db::Database,
    http::{ApiError, api_error, unavailable},
    session::{CompteAuthentifie, decrypt},
};

enum Request {
    Resume,
    Login(Box<ImapSession>, oneshot::Sender<bool>),
}

struct Worker {
    requests: mpsc::Sender<Request>,
    task: JoinHandle<()>,
}

impl Drop for Worker {
    fn drop(&mut self) {
        self.task.abort();
    }
}

struct Context {
    operations: lecture::Ordonnanceur,
    db: Arc<Database>,
    key: Option<LessSafeKey>,
    allow_test: bool,
    relais: anonaddy::Relais,
    priorites: priorites::Priorites,
    etat: Registre,
}

impl Context {
    #[cfg(test)]
    fn banc(db: Arc<Database>) -> Self {
        Self {
            db,
            key: None,
            allow_test: Default::default(),
            relais: Default::default(),
            operations: Default::default(),
            priorites: Default::default(),
            etat: Default::default(),
        }
    }

    async fn identifiants(
        self: &Arc<Self>,
        account: i64,
        smtp: bool,
    ) -> Result<(admin::Server, String, String), Error> {
        let context = self.clone();
        spawn_blocking(move || -> Result<_, Error> {
            let db = context.db.reader()?;
            let (profile, address, mut encrypted): (i64, String, Vec<u8>) = db.query_row(
                "SELECT server_profile_id, address, encrypted_secret FROM accounts WHERE id=?1",
                [account],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )?;
            let (_, domain) = address
                .rsplit_once('@')
                .ok_or("Domaine de compte absent.")?;
            let server = admin::for_mailbox(&db, &address, domain)?
                .filter(|s| s.id == profile)
                .ok_or("Profil du compte inactif.")?;
            server.profile.validate(context.allow_test)?;
            let key = context.key.as_ref().ok_or("Clé de messagerie absente.")?;
            if smtp
                && let Some((login, secret)) =
                    crate::session::installation::secret_smtp(&db, key, account)?
            {
                return Ok((server, login, secret));
            }
            let password = decrypt(key, profile, &address, &mut encrypted)?;
            Ok((server, address, password))
        })
        .await?
    }

    async fn reconnect(self: &Arc<Self>, account: i64) -> Result<ImapSession, LoginFailure> {
        let (server, address, password) = self
            .identifiants(account, false)
            .await
            .map_err(|_| LoginFailure::Unavailable)?;
        let connexion = admin::login_mailbox(&server.profile, &address, &password).await;
        match &connexion {
            Ok(_) => self.noter_secret(account, false).await,
            Err(LoginFailure::InvalidCredentials) => self.noter_secret(account, true).await,
            Err(LoginFailure::Unavailable) => {}
        }
        connexion
    }

    /// Marque la boîte à reconnecter après un refus de son secret enregistré, ou l’efface
    /// après une connexion réussie. Un refus qui dure garde l’heure du premier.
    async fn noter_secret(self: &Arc<Self>, account: i64, refuse: bool) {
        let db = self.db.clone();
        let ecrit = spawn_blocking(move || -> Result<(), Error> {
            let requete = match refuse {
                true => {
                    "INSERT OR IGNORE INTO mailbox_secret_refusals (account_id, refused_at)
                     VALUES (?1, unixepoch())"
                }
                false => "DELETE FROM mailbox_secret_refusals WHERE account_id = ?1",
            };
            db.writer()?.execute(requete, [account])?;
            Ok(())
        })
        .await;
        if !matches!(ecrit, Ok(Ok(()))) {
            tracing::warn!(
                account_id = account,
                "État du secret de la boîte non enregistré"
            );
        }
    }

    async fn discover(
        &self,
        account: i64,
        session: &mut ImapSession,
    ) -> Result<(bool, Vec<messages::Mailbox>), Error> {
        let discovery = discovery::discover(session).await?;
        let db = self.db.clone();
        spawn_blocking(move || {
            let mut writer = db.writer()?;
            store::save(&mut writer, account, &discovery)?;
            let mut boites = messages::mailboxes(&writer, account)?;
            for boite in &mut boites {
                boite.condstore = discovery.condstore;
            }
            Ok((discovery.idle, boites))
        })
        .await?
    }

    async fn prepare(
        self: &Arc<Self>,
        account: i64,
        request: Request,
    ) -> Result<(ImapSession, (bool, Vec<messages::Mailbox>)), LoginFailure> {
        let (mut session, reply) = match request {
            Request::Resume => (self.reconnect(account).await?, None),
            Request::Login(session, reply) => (*session, Some(reply)),
        };
        let folders = self.discover(account, &mut session).await;
        if let Some(reply) = reply {
            let _ = reply.send(folders.is_ok());
        }
        Ok((session, folders.map_err(|_| LoginFailure::Unavailable)?))
    }

    async fn run(self: Arc<Self>, account: i64, mut requests: mpsc::Receiver<Request>) {
        let mut next = requests.recv().await;
        while let Some(request) = next {
            let result = match self.prepare(account, request).await {
                Ok((session, (idle, folders))) => tokio::select! {
                    result = import::run(&self, session, &folders,idle) => match result {
                        // Un dossier renuméroté se reconstruit aussitôt, après une nouvelle découverte.
                        Err(erreur) if erreur.is::<imap::Regeneration>() => {
                            next = Some(Request::Resume);
                            continue;
                        }
                        // La cause d’une reprise se lit au journal : coupure, refus, délai…
                        autre => autre.map_err(|erreur| {
                            tracing::warn!(
                                account_id = account,
                                %erreur,
                                "Synchronisation du compte interrompue"
                            );
                            LoginFailure::Unavailable
                        }),
                    },
                    request = requests.recv() => {
                        next = request;
                        continue;
                    }
                },
                Err(failure) => Err(failure),
            };
            match result {
                Err(LoginFailure::Unavailable) => {
                    self.etat.echoue(account, etat::Panne::Injoignable)
                }
                Err(LoginFailure::InvalidCredentials) => {
                    self.etat.echoue(account, etat::Panne::SecretRefuse);
                }
                Ok(()) => {}
            }
            next = if matches!(result, Err(LoginFailure::Unavailable)) {
                tracing::warn!(
                    account_id = account,
                    "Synchronisation du compte à reprendre"
                );
                timeout(Duration::from_secs(30), requests.recv())
                    .await
                    .unwrap_or(Some(Request::Resume))
            } else {
                // Après un refus du secret enregistré, attendre une nouvelle authentification.
                requests.recv().await
            };
        }
    }
}

pub(crate) struct Synchronizer {
    context: Arc<Context>,
    workers: Mutex<HashMap<i64, Worker>>,
}

impl Synchronizer {
    pub(crate) fn start(
        db: Arc<Database>,
        key: Option<LessSafeKey>,
        allow_test: bool,
    ) -> Result<Self, Error> {
        let sync = Self {
            context: Arc::new(Context {
                db,
                key,
                allow_test,
                relais: anonaddy::Relais::configuration()?,
                operations: Default::default(),
                priorites: Default::default(),
                etat: Registre::default(),
            }),
            workers: Mutex::default(),
        };
        if sync.context.key.is_some() {
            let reader = sync.context.db.reader()?;
            let mut query = reader.prepare("SELECT id FROM accounts")?;
            for id in query.query_map([], |r| r.get(0))? {
                sync.worker(id?)?
                    .try_send(Request::Resume)
                    .map_err(|_| "Synchroniseur indisponible.")?;
            }
        }
        Ok(sync)
    }

    fn worker(&self, account: i64) -> Result<mpsc::Sender<Request>, Error> {
        let mut workers = self
            .workers
            .lock()
            .map_err(|_| "Registre des tâches indisponible.")?;
        if !self.context.db.reader()?.query_row(
            "SELECT EXISTS(SELECT 1 FROM accounts WHERE id=?1)",
            [account],
            |r| r.get::<_, bool>(0),
        )? {
            return Err("Boîte retirée.".into());
        }
        let worker = workers.entry(account).or_insert_with(|| {
            let (requests, receiver) = mpsc::channel(1);
            let task = tokio::spawn(self.context.clone().run(account, receiver));
            Worker { requests, task }
        });
        Ok(worker.requests.clone())
    }

    pub(crate) fn retirer(&self, account: i64) -> Result<(), Error> {
        self.workers
            .lock()
            .map_err(|_| "Registre des tâches indisponible.")?
            .remove(&account);
        self.context.etat.oublier(account);
        Ok(())
    }

    /// État de la synchronisation des comptes, pour l’exploitation.
    pub(crate) fn etat(&self) -> Registre {
        self.context.etat.clone()
    }

    /// Relance la vérification d’un dossier. Un compte suivi le vérifie aussitôt ; un compte
    /// en panne reprend tout son cycle sans attendre la fin de son délai.
    pub(crate) fn relancer(&self, account: i64, folder: i64) -> Result<(), Error> {
        if self.context.etat.lire(account).erreur.is_none() {
            let _ = self.context.db.visites().send((account, folder));
            return Ok(());
        }
        match self.worker(account)?.try_send(Request::Resume) {
            Err(mpsc::error::TrySendError::Closed(_)) => Err("Synchroniseur arrêté.".into()),
            // Une demande déjà en attente reprendra le cycle aussi.
            _ => Ok(()),
        }
    }

    /// Une connexion fédérée ne prouve aucun secret de messagerie : chaque boîte se connecte
    /// avec le sien. Un refus la marque à reconnecter sans toucher aux autres ; une boîte qui
    /// attendait une nouvelle authentification reprend avec cette connexion.
    pub(crate) async fn verifier_secret(&self, account: i64) {
        match self.context.reconnect(account).await {
            Ok(session) => {
                let attendait = self.context.etat.lire(account).erreur.map(|e| e.classe)
                    == Some(etat::Panne::SecretRefuse);
                // La boîte a déjà ses dossiers : la connexion n’attend pas leur découverte.
                if attendait && self.confier(account, session).await.is_err() {
                    tracing::warn!(account_id = account, "Reprise de la boîte impossible");
                }
            }
            Err(LoginFailure::InvalidCredentials) => {
                self.context.etat.echoue(account, etat::Panne::SecretRefuse)
            }
            Err(LoginFailure::Unavailable) => {}
        }
    }

    pub(crate) async fn on_login(
        &self,
        account: i64,
        session: ImapSession,
        has_marker: bool,
    ) -> Result<(), Error> {
        let result = self.confier(account, session).await?;
        if !has_marker && !result.await? {
            return Err("Premier rattachement incomplet.".into());
        }
        Ok(())
    }

    /// Confie une connexion au synchroniseur de la boîte. La réponse rendue dit, une fois
    /// connue, si la découverte de ses dossiers a abouti.
    async fn confier(
        &self,
        account: i64,
        session: ImapSession,
    ) -> Result<oneshot::Receiver<bool>, Error> {
        let (reply, result) = oneshot::channel();
        self.worker(account)?
            .send(Request::Login(Box::new(session), reply))
            .await
            .map_err(|_| "Synchroniseur arrêté.")?;
        Ok(result)
    }
}

#[derive(Serialize)]
pub(crate) struct Folders {
    folders: Vec<store::FolderView>,
}

pub(crate) async fn folders(
    account: CompteAuthentifie,
    State(db): State<Arc<Database>>,
) -> Result<Json<Folders>, ApiError> {
    let folders = read(db, account, store::folders).await?;
    Ok(Json(Folders { folders }))
}

#[derive(Deserialize)]
pub(crate) struct ChoixArchives {
    dossier: i64,
}

/// Associe aux archives du compte un de ses dossiers personnels, puis rend la liste à jour.
pub(crate) async fn choisir_archives(
    account: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    choix: Result<Json<ChoixArchives>, JsonRejection>,
) -> Result<Json<Folders>, ApiError> {
    let invalide = |statut| {
        api_error(
            statut,
            "dossier_invalide",
            "Ce dossier ne peut pas recevoir les archives.",
        )
    };
    let Json(choix) = choix.map_err(|e| invalide(e.status()))?;
    let compte = account.account_id;
    let folders = spawn_blocking(move || -> Result<_, Error> {
        let writer = db.writer()?;
        if !store::choose_archive(&writer, compte, choix.dossier)? {
            return Ok(None);
        }
        Ok(Some(store::folders(&writer, compte)?))
    })
    .await
    .map_err(unavailable)?
    .map_err(unavailable)?
    .ok_or_else(|| invalide(StatusCode::UNPROCESSABLE_ENTITY))?;
    Ok(Json(Folders { folders }))
}

#[derive(Serialize)]
pub(crate) struct Screener {
    senders: Vec<messages::PendingSender>,
}

pub(crate) async fn screener(
    account: CompteAuthentifie,
    State(db): State<Arc<Database>>,
) -> Result<Json<Screener>, ApiError> {
    let senders = read(db, account, messages::pending).await?;
    Ok(Json(Screener { senders }))
}

async fn read<T: Send + 'static>(
    db: Arc<Database>,
    account: CompteAuthentifie,
    query: fn(&rusqlite::Connection, i64) -> rusqlite::Result<T>,
) -> Result<T, ApiError> {
    spawn_blocking(move || -> Result<_, Error> { Ok(query(&*db.reader()?, account.account_id)?) })
        .await
        .map_err(unavailable)?
        .map_err(unavailable)
}

#[cfg(test)]
mod relance {
    use super::*;
    use crate::test_support::{BOITES_DE_TEST, TestApp};

    #[tokio::test]
    async fn un_compte_suivi_verifie_le_dossier_et_un_compte_en_panne_reprend_son_cycle()
    -> Result<(), Error> {
        let app = TestApp::new()?;
        app.db.writer()?.execute_batch(BOITES_DE_TEST)?;
        let sync = Synchronizer::start(app.db.clone(), None, true)?;
        let mut visites = app.db.visites().subscribe();
        sync.relancer(1, 2)?;
        assert_eq!(visites.try_recv()?, (1, 2));
        // En panne, le compte reprend tout son cycle au lieu d’attendre une visite.
        sync.etat().echoue(1, etat::Panne::Injoignable);
        sync.relancer(1, 2)?;
        assert!(visites.try_recv().is_err());
        assert!(sync.workers.lock().unwrap().contains_key(&1));
        // Un compte retiré n’a plus d’état ni de tâche.
        sync.retirer(1)?;
        assert_eq!(sync.etat().lire(1), EtatCompte::default());
        // Un compte inconnu n’a ni état ni tâche : sa relance aboutit, quel que soit le dossier.
        assert!(sync.relancer(9, 9).is_ok());
        Ok(())
    }
}
