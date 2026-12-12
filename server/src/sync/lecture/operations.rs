//! Application distante des opérations enregistrées, dans leur ordre d’arrivée.

use std::{
    collections::BTreeMap,
    sync::{Arc, PoisonError},
    time::Duration,
};

use tokio::{sync::Notify, task::spawn_blocking, time::timeout};

use super::Lecteur;
use crate::{
    Error, brouillons,
    db::Database,
    operations::{Action, Depot, Lot, comptes_en_attente, conclure, prochain, tenter},
    sync::imap::{Refus, Regeneration},
};

const REPRISE: Duration = Duration::from_secs(10);

impl Lecteur {
    /// Au démarrage, les opérations restées en attente reprennent d’elles-mêmes.
    pub(super) fn reprendre(&self) {
        let db = &self.context.db;
        comptes_en_attente(db)
            .into_iter()
            .chain(brouillons::comptes_en_attente(db))
            .chain(brouillons::envoi::reprendre(db))
            .flatten()
            .for_each(|compte| self.appliquer(compte));
    }

    /// Réveille l’application des opérations en attente du compte.
    pub(crate) fn appliquer(&self, compte: i64) {
        self.files
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .entry(compte)
            .or_insert_with(|| {
                let reveil = Arc::new(Notify::new());
                tokio::spawn(self.clone().boucle(compte, reveil.clone()));
                reveil
            })
            .notify_one();
    }

    async fn boucle(self, compte: i64, reveil: Arc<Notify>) {
        loop {
            reveil.notified().await;
            loop {
                match self.tenter(compte).await {
                    Ok(None) => break,
                    // Un envoi attend son échéance : l’attente n’est pas une panne.
                    Ok(Some(attente)) => {
                        let _ = timeout(attente, reveil.notified()).await;
                    }
                    // Messagerie injoignable : nouvel essai au prochain réveil ou après le délai.
                    Err(_) => {
                        tracing::warn!(account_id = compte, "Opérations en attente à reprendre");
                        let _ = timeout(REPRISE, reveil.notified()).await;
                    }
                }
            }
        }
    }

    /// Applique ce qui est dû. Rend le délai avant la prochaine soumission programmée.
    async fn tenter(&self, compte: i64) -> Result<Option<Duration>, Error> {
        let _ecriture = self.ecriture(compte).await;
        let envois = self.traiter_envois(compte).await;
        let operations = self.rattraper(compte).await;
        let brouillons = self.deposer_brouillons(compte).await;
        let attente = envois?;
        operations.and(brouillons).map(|()| attente)
    }

    /// Applique toutes les opérations en attente. L’appelant détient l’écriture du compte.
    pub(crate) async fn rattraper(&self, compte: i64) -> Result<(), Error> {
        let db = &self.context.db;
        while let Some(lot) = sqlite(db, move |db| prochain(db, compte)).await? {
            let lot = Arc::new(lot);
            let depot = self.deposer(compte, &lot).await?;
            sqlite(db, move |db| conclure(db, compte, &lot, &depot)).await?;
        }
        Ok(())
    }

    async fn deposer(&self, compte: i64, lot: &Arc<Lot>) -> Result<Depot, Error> {
        // Dossier disparu ou régénéré : plus aucune de ces lettres n’est joignable.
        let Some(chemin) = &lot.chemin else {
            return Ok(Depot::Applique(BTreeMap::new()));
        };
        let reponse = match &lot.action {
            Action::Drapeau { drapeau, valeur } => self
                .marquer(compte, lot.generation, chemin, &lot.uids, drapeau, *valeur)
                .await
                .map(Depot::Applique),
            Action::Deplacement(Some(arrivee)) => {
                self.deplacer(compte, lot, chemin, Some(&arrivee.chemin))
                    .await
            }
            Action::Suppression => self.deplacer(compte, lot, chemin, None).await,
            Action::Copie(Some(arrivee)) => {
                let depart = self.partir(compte, lot.generation, chemin, &lot.uids).await;
                match depart {
                    Ok(depart) => depart.copier(&arrivee.chemin).await,
                    Err(erreur) => Err(erreur),
                }
            }
            // Le dossier d’arrivée a disparu : les lettres restent où elles sont.
            Action::Deplacement(None) | Action::Copie(None) => Err(Refus.into()),
        };
        match reponse {
            Ok(depot) => Ok(depot),
            Err(refus) if refus.is::<Refus>() => Ok(Depot::Refuse),
            Err(regeneration) if regeneration.is::<Regeneration>() => {
                // L’opération attend la reconstruction du dossier, que la visite déclenche.
                let _ = self.context.db.visites().send((compte, lot.dossier));
                Err(regeneration)
            }
            Err(panne) => Err(panne),
        }
    }

    async fn deplacer(
        &self,
        compte: i64,
        lot: &Arc<Lot>,
        chemin: &str,
        arrivee: Option<&str>,
    ) -> Result<Depot, Error> {
        let depart = self
            .partir(compte, lot.generation, chemin, &lot.uids)
            .await?;
        // La trace précède la commande : une coupure ne fera pas passer pour
        // disparue une lettre que cette commande a déplacée.
        let (trace, presentes) = (lot.clone(), depart.presentes.clone());
        sqlite(&self.context.db, move |db| tenter(db, &trace, &presentes)).await?;
        depart.transferer(arrivee).await
    }
}

pub(super) async fn sqlite<T: Send + 'static>(
    db: &Arc<Database>,
    action: impl FnOnce(&Database) -> Result<T, Error> + Send + 'static,
) -> Result<T, Error> {
    let db = db.clone();
    spawn_blocking(move || action(&db)).await?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        sync::Context,
        test_support::{BOITES_DE_TEST, TestApp},
    };

    #[tokio::test]
    async fn le_demarrage_reprend_les_comptes_dont_une_ecriture_attend() -> Result<(), Error> {
        let app = TestApp::new()?;
        app.db.writer()?.execute_batch(BOITES_DE_TEST)?;
        app.db.writer()?.execute_batch(
            "INSERT INTO operations(account_id,id,kind) VALUES (2,'a','lu'),(2,'b','lu');
             INSERT INTO operations(account_id,id,kind,state) VALUES (1,'c','lu','confirmee');",
        )?;
        let lecteur = Lecteur {
            context: Arc::new(Context {
                db: app.db.clone(),
                key: None,
                allow_test: Default::default(),
                priorites: Default::default(),
                etat: Default::default(),
            }),
            ecritures: Default::default(),
            files: Default::default(),
        };
        lecteur.reprendre();
        let repris = || -> Vec<i64> {
            let mut comptes: Vec<i64> = lecteur.files.lock().unwrap().keys().copied().collect();
            comptes.sort_unstable();
            comptes
        };
        assert_eq!(repris(), [2]);
        // Un brouillon enregistré sans avoir été déposé reprend lui aussi.
        app.db.writer()?.execute_batch(
            "INSERT INTO drafts(account_id,id,identity,recipients,subject,body_text,body_html)
                 VALUES (1,'d','alice@recette.test','{}','','','');
             INSERT INTO drafts(account_id,id,identity,recipients,subject,body_text,body_html,deposit)
                 VALUES (1,'e','alice@recette.test','{}','','','','depose');",
        )?;
        lecteur.reprendre();
        assert_eq!(repris(), [1, 2]);

        // Après un arrêt, le classement d’un envoi accepté peut être le seul travail restant.
        app.db.writer()?.execute_batch(
            "UPDATE operations SET state='confirmee';
             UPDATE drafts SET deposit='depose';
             INSERT INTO outbox(account_id,id,draft_id,draft_version,message_id,state,sender,recipients,blind_header,mime,attachments)
               VALUES (2,'recu','d',1,'envoi@recette.test','accepte','bob@recette.test','[]',x'',x'61','[]');"
        )?;
        let nouveau = Lecteur {
            files: Default::default(),
            ..lecteur.clone()
        };
        nouveau.reprendre();
        let comptes: Vec<i64> = nouveau.files.lock().unwrap().keys().copied().collect();
        assert_eq!(comptes, [2]);
        Ok(())
    }
}
