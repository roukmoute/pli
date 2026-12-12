//! État de la synchronisation de chaque compte, pour l’exploitation. Il vit en mémoire : un
//! redémarrage le remet à blanc jusqu’à la première vérification de chaque dossier.

use std::{
    collections::{BTreeMap, HashMap},
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};

use serde::Serialize;

/// Classe d’une synchronisation interrompue. Elle ne cite ni adresse ni réponse du serveur.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Panne {
    /// La messagerie ne répond pas, ou la connexion est tombée : nouvel essai dans 30 s.
    Injoignable,
    /// La messagerie refuse le secret enregistré : la boîte attend une nouvelle connexion.
    SecretRefuse,
}

impl Panne {
    pub(crate) fn nom(self) -> &'static str {
        match self {
            Self::Injoignable => "injoignable",
            Self::SecretRefuse => "secret_refuse",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Erreur {
    pub classe: Panne,
    /// Heure Unix de la première panne de cette classe depuis la dernière réussite.
    pub depuis: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub(crate) struct EtatCompte {
    /// Heure Unix de la dernière vérification réussie d’un dossier du compte.
    pub derniere_reussite: Option<i64>,
    pub erreur: Option<Erreur>,
    /// Heure Unix de la dernière vérification réussie de chaque dossier.
    pub dossiers: BTreeMap<i64, i64>,
}

fn maintenant() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() as i64)
}

#[derive(Clone, Default)]
pub(crate) struct Registre(Arc<Mutex<HashMap<i64, EtatCompte>>>);

impl Registre {
    fn modifier(&self, compte: i64, changement: impl FnOnce(&mut EtatCompte)) {
        if let Ok(mut comptes) = self.0.lock() {
            changement(comptes.entry(compte).or_default());
        }
    }

    /// Un dossier vient d’être relu jusqu’à la dernière lettre annoncée par la messagerie.
    pub(crate) fn verifie(&self, compte: i64, dossier: i64) {
        let heure = maintenant();
        self.modifier(compte, |etat| {
            etat.dossiers.insert(dossier, heure);
            etat.derniere_reussite = Some(heure);
            etat.erreur = None;
        });
    }

    /// La synchronisation du compte s’est interrompue. Une panne qui dure garde son début.
    pub(crate) fn echoue(&self, compte: i64, classe: Panne) {
        let heure = maintenant();
        self.modifier(compte, |etat| {
            if etat.erreur.as_ref().map(|e| e.classe) != Some(classe) {
                etat.erreur = Some(Erreur {
                    classe,
                    depuis: heure,
                });
            }
        });
    }

    pub(crate) fn lire(&self, compte: i64) -> EtatCompte {
        self.0
            .lock()
            .ok()
            .and_then(|comptes| comptes.get(&compte).cloned())
            .unwrap_or_default()
    }

    pub(crate) fn oublier(&self, compte: i64) {
        if let Ok(mut comptes) = self.0.lock() {
            comptes.remove(&compte);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn une_verification_efface_la_panne_et_une_panne_qui_dure_garde_son_debut() {
        let registre = Registre::default();
        assert_eq!(registre.lire(3), EtatCompte::default());
        registre.echoue(3, Panne::Injoignable);
        let debut = registre.lire(3).erreur.unwrap();
        assert_eq!(debut.classe, Panne::Injoignable);
        // La même panne, relevée plus tard, garde l’heure où elle a commencé.
        registre.0.lock().unwrap().get_mut(&3).unwrap().erreur = Some(Erreur {
            classe: Panne::Injoignable,
            depuis: 10,
        });
        registre.echoue(3, Panne::Injoignable);
        assert_eq!(registre.lire(3).erreur.unwrap().depuis, 10);
        registre.echoue(3, Panne::SecretRefuse);
        assert_eq!(registre.lire(3).erreur.unwrap().classe, Panne::SecretRefuse);
        registre.verifie(3, 12);
        let etat = registre.lire(3);
        assert_eq!(etat.erreur, None);
        let heure = etat.derniere_reussite.unwrap();
        assert!(heure >= debut.depuis);
        assert_eq!(etat.dossiers, BTreeMap::from([(12, heure)]));
        // Un autre compte reste à part, et un compte retiré est oublié.
        assert_eq!(registre.lire(4), EtatCompte::default());
        registre.oublier(3);
        assert_eq!(registre.lire(3), EtatCompte::default());
    }
}
