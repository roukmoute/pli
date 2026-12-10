//! Récupération du corps d’une lettre sur la messagerie. Les demandes simultanées du
//! même corps partagent une seule récupération. Une lecture ne rejoint un préchargement
//! que s’il a commencé : sinon elle prend son propre tour, devant lui, et le
//! préchargement trouvera ensuite le corps rangé.

use std::{
    collections::HashMap,
    future::Future,
    pin::Pin,
    sync::{
        Arc, Mutex, PoisonError,
        atomic::{AtomicBool, Ordering},
    },
};

use futures_util::future::{FutureExt, Shared, WeakShared};

use super::{
    rendu::{self, Contenu},
    sqlite,
    stockage::{self, Cible, Cle},
};
use crate::{
    db::Database,
    sync::{Lecteur, Priorite},
};

/// Issue d’une récupération, partagée entre les demandes qui l’attendent.
#[derive(Clone)]
pub(super) enum Recu {
    Disponible(Contenu),
    /// La lettre a quitté la messagerie ou la base.
    Absente,
    /// La messagerie n’a pas répondu.
    Indisponible,
    /// La base n’a pas répondu.
    Panne,
}

type Futur = Pin<Box<dyn Future<Output = Recu> + Send>>;

struct EnCours {
    priorite: Priorite,
    commencee: Arc<AtomicBool>,
    recuperation: WeakShared<Futur>,
}

/// Récupérations en cours, par compte et par lettre. Une récupération que toutes ses
/// demandes abandonnent s’arrête : l’entrée ne la garde pas en vie.
#[derive(Clone, Default)]
pub(crate) struct Recuperations {
    en_cours: Arc<Mutex<HashMap<(i64, Cle), EnCours>>>,
}

impl Recuperations {
    /// Rejoint la récupération en cours du même corps si elle passe au moins aussi tôt
    /// ou si son tour est venu ; sinon en lance une avec `lancer`.
    pub(super) fn rejoindre<F>(
        &self,
        compte: i64,
        cle: Cle,
        priorite: Priorite,
        lancer: impl FnOnce(Arc<AtomicBool>) -> F,
    ) -> Shared<Futur>
    where
        F: Future<Output = Recu> + Send + 'static,
    {
        let mut en_cours = self.en_cours.lock().unwrap_or_else(PoisonError::into_inner);
        en_cours.retain(|_, entree| entree.recuperation.upgrade().is_some());
        if let Some(entree) = en_cours.get(&(compte, cle))
            && (entree.priorite <= priorite || entree.commencee.load(Ordering::Acquire))
            && let Some(recuperation) = entree.recuperation.upgrade()
        {
            return recuperation;
        }
        let commencee = Arc::new(AtomicBool::default());
        let futur: Futur = Box::pin(lancer(commencee.clone()));
        let recuperation = futur.shared();
        if let Some(faible) = recuperation.downgrade() {
            en_cours.insert(
                (compte, cle),
                EnCours {
                    priorite,
                    commencee,
                    recuperation: faible,
                },
            );
        }
        recuperation
    }
}

/// Attend le tour de la demande, puis récupère, analyse et range le corps, sauf si une
/// autre demande l’a rangé pendant l’attente.
pub(super) async fn recuperer(
    db: Arc<Database>,
    lecteur: Lecteur,
    compte: i64,
    cle: Cle,
    chemin: String,
    priorite: Priorite,
    commencee: Arc<AtomicBool>,
) -> Recu {
    let _tour = lecteur.tour(compte, priorite).await;
    commencee.store(true, Ordering::Release);
    match sqlite(db.clone(), move |db| stockage::cible(db, compte, cle)).await {
        Ok(Some(Cible {
            contenu: Some(contenu),
            ..
        })) => return Recu::Disponible(contenu),
        Ok(Some(_)) => {}
        Ok(None) => return Recu::Absente,
        Err(_) => return Recu::Panne,
    }
    let octets = match lecteur.contenu(compte, cle, &chemin).await {
        Ok(Some(octets)) => octets,
        Ok(None) => return Recu::Absente,
        Err(_) => return Recu::Indisponible,
    };
    match sqlite(db, move |db| {
        let (contenu, images, texte) = rendu::analyser(&octets)?;
        Ok(stockage::conserver(db, compte, cle, &contenu, &images, &texte)?.then_some(contenu))
    })
    .await
    {
        Ok(Some(contenu)) => Recu::Disponible(contenu),
        Ok(None) => Recu::Absente,
        Err(_) => Recu::Panne,
    }
}

#[cfg(test)]
mod tests {
    use super::{Cle, Priorite, Recu, Recuperations};
    use std::sync::{
        Arc,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    };
    use tokio::sync::oneshot;

    const CLE: Cle = Cle {
        dossier: 1,
        generation: 1,
        uid: 3,
    };

    // Compte les lancements ; chaque récupération attend `fin` pour aboutir.
    struct Banc {
        recuperations: Recuperations,
        lancements: Arc<AtomicUsize>,
    }

    impl Banc {
        fn new() -> Self {
            Self {
                recuperations: Recuperations::default(),
                lancements: Arc::default(),
            }
        }

        fn demander(
            &self,
            compte: i64,
            cle: Cle,
            priorite: Priorite,
            commencer: bool,
        ) -> (
            futures_util::future::Shared<super::Futur>,
            Option<oneshot::Sender<()>>,
        ) {
            let lancements = self.lancements.clone();
            let (fin, attente) = oneshot::channel();
            let avant = self.lancements();
            let recuperation = self.recuperations.rejoindre(
                compte,
                cle,
                priorite,
                |commencee: Arc<AtomicBool>| {
                    lancements.fetch_add(1, Ordering::SeqCst);
                    commencee.store(commencer, Ordering::SeqCst);
                    async move {
                        let _ = attente.await;
                        Recu::Absente
                    }
                },
            );
            // Seule la demande qui lance la récupération la termine.
            (recuperation, (self.lancements() > avant).then_some(fin))
        }

        fn lancements(&self) -> usize {
            self.lancements.load(Ordering::SeqCst)
        }
    }

    #[tokio::test]
    async fn deux_demandes_du_meme_corps_partagent_une_recuperation() {
        let banc = Banc::new();
        let (premiere, fin) = banc.demander(1, CLE, Priorite::Lecture, false);
        let (seconde, _) = banc.demander(1, CLE, Priorite::Lecture, false);
        // Un préchargement rejoint aussi une lecture du même corps.
        let (prechargement, _) = banc.demander(1, CLE, Priorite::Prechargement, false);
        assert_eq!(banc.lancements(), 1);
        // Un autre compte ou une autre lettre a sa propre récupération.
        let autre = Cle { uid: 4, ..CLE };
        let _ailleurs = (
            banc.demander(2, CLE, Priorite::Lecture, false),
            banc.demander(1, autre, Priorite::Lecture, false),
        );
        assert_eq!(banc.lancements(), 3);
        fin.unwrap().send(()).unwrap();
        for recu in [premiere.await, seconde.await, prechargement.await] {
            assert!(matches!(recu, Recu::Absente));
        }
    }

    #[tokio::test]
    async fn une_lecture_ne_rejoint_qu_un_prechargement_deja_commence() {
        let banc = Banc::new();
        let (_attente, _) = banc.demander(1, CLE, Priorite::Prechargement, false);
        // Ce préchargement attend encore son tour : la lecture passe devant lui.
        let (_lecture, _) = banc.demander(1, CLE, Priorite::Lecture, false);
        assert_eq!(banc.lancements(), 2);
        let autre = Cle { uid: 4, ..CLE };
        let (_parti, _) = banc.demander(1, autre, Priorite::Prechargement, true);
        let (_suivante, _) = banc.demander(1, autre, Priorite::Lecture, false);
        // Deux préchargements du même corps n’en font qu’un.
        let (_double, _) = banc.demander(1, autre, Priorite::Prechargement, false);
        assert_eq!(banc.lancements(), 3);
    }

    #[tokio::test]
    async fn une_recuperation_abandonnee_s_arrete_et_laisse_place_a_la_suivante() {
        let banc = Banc::new();
        let (abandonnee, fin) = banc.demander(1, CLE, Priorite::Lecture, false);
        drop(abandonnee);
        // Sa fin ne sert plus : la récupération a disparu avec sa dernière demande.
        assert!(fin.unwrap().send(()).is_err());
        let (reprise, fin) = banc.demander(1, CLE, Priorite::Lecture, false);
        assert_eq!(banc.lancements(), 2);
        fin.unwrap().send(()).unwrap();
        assert!(matches!(reprise.await, Recu::Absente));
    }
}
