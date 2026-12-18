//! Ordre des travaux IMAP d’un compte. Une lecture demandée par l’utilisateur part
//! aussitôt ; un préchargement attend qu’aucune lecture ne soit demandée ; un lot
//! d’indexation attend qu’aucune lecture ni aucun préchargement ne le soit.

use std::{
    collections::HashMap,
    sync::{Arc, Mutex, PoisonError},
};

use tokio::sync::watch;

/// Rang d’un travail : chacun passe avant ceux qui le suivent, et se compare ainsi.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum Priorite {
    Lecture,
    Prechargement,
    Indexation,
}

/// Rang d’un travail qui cède le pas : une lecture n’attend jamais.
#[derive(Clone, Copy)]
enum Attente {
    Prechargement,
    Indexation,
}

impl Priorite {
    /// Ce que ce travail attend avant de partir, s’il attend.
    fn attente(self) -> Option<Attente> {
        match self {
            Priorite::Lecture => None,
            Priorite::Prechargement => Some(Attente::Prechargement),
            Priorite::Indexation => Some(Attente::Indexation),
        }
    }
}

// Travaux demandés, en attente ou en cours, qui passent avant l’indexation.
#[derive(Default)]
struct Etat {
    lectures: usize,
    prechargements: usize,
}

impl Etat {
    fn compteur(&mut self, priorite: Priorite) -> Option<&mut usize> {
        match priorite {
            Priorite::Lecture => Some(&mut self.lectures),
            Priorite::Prechargement => Some(&mut self.prechargements),
            Priorite::Indexation => None,
        }
    }

    fn libre(&self, attente: Attente) -> bool {
        match attente {
            Attente::Prechargement => self.lectures == 0,
            Attente::Indexation => self.lectures + self.prechargements == 0,
        }
    }
}

#[derive(Default)]
pub(crate) struct Priorites {
    comptes: Mutex<HashMap<i64, Arc<watch::Sender<Etat>>>>,
}

/// Place d’un travail dans l’ordre de son compte, rendue quand elle tombe, même
/// pendant l’attente : un travail abandonné ne retient pas ceux qui le suivent.
pub(crate) struct Tour {
    canal: Arc<watch::Sender<Etat>>,
    priorite: Priorite,
}

impl Drop for Tour {
    fn drop(&mut self) {
        let priorite = self.priorite;
        self.canal.send_modify(|etat| {
            if let Some(nombre) = etat.compteur(priorite) {
                *nombre -= 1;
            }
        });
    }
}

impl Priorites {
    fn canal(&self, compte: i64) -> Arc<watch::Sender<Etat>> {
        self.comptes
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .entry(compte)
            .or_insert_with(|| Arc::new(watch::Sender::new(Etat::default())))
            .clone()
    }

    /// Attend que plus aucun travail de rang supérieur ne soit demandé pour ce compte.
    pub(crate) async fn tour(&self, compte: i64, priorite: Priorite) -> Tour {
        let canal = self.canal(compte);
        canal.send_modify(|etat| {
            if let Some(nombre) = etat.compteur(priorite) {
                *nombre += 1;
            }
        });
        let tour = Tour { canal, priorite };
        if let Some(attente) = priorite.attente() {
            let mut recepteur = tour.canal.subscribe();
            // Le tour garde l’émetteur : le canal reste ouvert pendant l’attente.
            let _ = recepteur.wait_for(|etat| etat.libre(attente)).await;
        }
        tour
    }
}

#[cfg(test)]
mod tests {
    use super::{Priorite, Priorites, Tour};
    use std::{sync::Arc, time::Duration};
    use tokio::{
        task::JoinHandle,
        time::{sleep, timeout},
    };

    const BREF: Duration = Duration::from_millis(50);

    fn attendre(priorites: &Arc<Priorites>, compte: i64, priorite: Priorite) -> JoinHandle<Tour> {
        let priorites = priorites.clone();
        tokio::spawn(async move { priorites.tour(compte, priorite).await })
    }

    #[tokio::test(start_paused = true)]
    async fn chaque_rang_attend_les_travaux_qui_passent_avant_lui() {
        let priorites = Arc::new(Priorites::default());
        let premiere = timeout(BREF, priorites.tour(1, Priorite::Lecture))
            .await
            .expect("une lecture part aussitôt");
        // Une lecture n’attend jamais, pas même une autre lecture.
        let seconde = timeout(BREF, priorites.tour(1, Priorite::Lecture))
            .await
            .expect("une lecture part aussitôt");
        let prechargement = attendre(&priorites, 1, Priorite::Prechargement);
        let indexation = attendre(&priorites, 1, Priorite::Indexation);
        sleep(BREF).await;
        assert!(!prechargement.is_finished() && !indexation.is_finished());
        // Les comptes ne s’attendent pas entre eux.
        timeout(BREF, priorites.tour(2, Priorite::Indexation))
            .await
            .expect("l’autre compte indexe");
        drop(premiere);
        sleep(BREF).await;
        assert!(!prechargement.is_finished(), "une lecture reste demandée");
        drop(seconde);
        let precharge = timeout(BREF, prechargement)
            .await
            .expect("le préchargement part après les lectures")
            .unwrap();
        sleep(BREF).await;
        assert!(
            !indexation.is_finished(),
            "l’indexation attend le préchargement"
        );
        drop(precharge);
        timeout(BREF, indexation)
            .await
            .expect("l’indexation reprend")
            .unwrap();
    }

    #[tokio::test(start_paused = true)]
    async fn un_travail_abandonne_pendant_son_attente_rend_sa_place() {
        let priorites = Arc::new(Priorites::default());
        let lecture = timeout(BREF, priorites.tour(1, Priorite::Lecture))
            .await
            .expect("une lecture part aussitôt");
        let prechargement = attendre(&priorites, 1, Priorite::Prechargement);
        sleep(BREF).await;
        prechargement.abort();
        assert!(prechargement.await.is_err());
        drop(lecture);
        timeout(BREF, priorites.tour(1, Priorite::Indexation))
            .await
            .expect("plus rien ne passe avant l’indexation");
    }
}
