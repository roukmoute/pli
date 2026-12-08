//! Issue d’une soumission : la réponse du relais à chaque destinataire et la classe
//! d’un refus. Une réponse garde l’adresse : elle n’est montrée qu’à son compte et
//! n’entre jamais dans les journaux.

use serde::{Deserialize, Serialize};

/// Réponse du relais à la commande RCPT TO d’un destinataire.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(crate) struct Reponse {
    pub adresse: String,
    pub code: u16,
    pub texte: String,
}

impl Reponse {
    pub(crate) fn acceptee(&self) -> bool {
        self.code / 100 == 2
    }
}

/// Commande à laquelle le relais répond.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Etape {
    Identification,
    Expediteur,
    Destinataire,
    Donnees,
}

/// Classe d’un refus. Un refus temporaire se retente plus tard ; les autres
/// rendent le brouillon à son auteur.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Echec {
    Identification,
    Destinataire,
    Taille,
    Temporaire,
    Definitive,
}

impl Echec {
    pub(crate) fn classer(code: u16, etape: Etape) -> Self {
        match (code / 100, code, etape) {
            (4, _, _) => Self::Temporaire,
            (_, _, Etape::Identification) => Self::Identification,
            (_, 552, _) => Self::Taille,
            (_, _, Etape::Destinataire) => Self::Destinataire,
            _ => Self::Definitive,
        }
    }

    pub(crate) fn nom(self) -> &'static str {
        match self {
            Self::Identification => "identification",
            Self::Destinataire => "destinataire",
            Self::Taille => "taille",
            Self::Temporaire => "temporaire",
            Self::Definitive => "definitive",
        }
    }

    /// Sans destinataire accepté, l’envoi n’attend que si chaque refus est temporaire.
    /// Sinon, le premier refus durable donne sa classe.
    pub(crate) fn sans_destinataire(reponses: &[Reponse]) -> Self {
        reponses
            .iter()
            .map(|r| Self::classer(r.code, Etape::Destinataire))
            .find(|echec| *echec != Self::Temporaire)
            .unwrap_or(Self::Temporaire)
    }
}

/// Ce que la tentative a obtenu du relais.
#[derive(Debug, PartialEq)]
pub(crate) enum Issue {
    Acceptee(Vec<Reponse>),
    Refusee(Echec, Vec<Reponse>),
    /// La lettre est partie sans que le relais confirme l’avoir prise.
    Incertaine(Vec<Reponse>),
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reponse(code: u16) -> Reponse {
        Reponse {
            adresse: "zoe@exemple.test".into(),
            code,
            texte: String::new(),
        }
    }

    #[test]
    fn classe_chaque_refus_selon_son_code_et_sa_commande() {
        for (code, etape, attendu) in [
            (421, Etape::Identification, Echec::Temporaire),
            (451, Etape::Donnees, Echec::Temporaire),
            (535, Etape::Identification, Echec::Identification),
            (552, Etape::Donnees, Echec::Taille),
            (552, Etape::Destinataire, Echec::Taille),
            (550, Etape::Destinataire, Echec::Destinataire),
            (553, Etape::Expediteur, Echec::Definitive),
            (554, Etape::Donnees, Echec::Definitive),
        ] {
            assert_eq!(Echec::classer(code, etape), attendu, "{code}");
        }
        assert_eq!(
            [
                Echec::Identification,
                Echec::Destinataire,
                Echec::Taille,
                Echec::Temporaire,
                Echec::Definitive
            ]
            .map(Echec::nom),
            [
                "identification",
                "destinataire",
                "taille",
                "temporaire",
                "definitive"
            ]
        );
    }

    #[test]
    fn n_attend_que_des_refus_tous_temporaires() {
        assert_eq!(
            Echec::sans_destinataire(&[reponse(450), reponse(451)]),
            Echec::Temporaire
        );
        assert_eq!(
            Echec::sans_destinataire(&[reponse(450), reponse(550)]),
            Echec::Destinataire
        );
        assert_eq!(
            Echec::sans_destinataire(&[reponse(452), reponse(552), reponse(550)]),
            Echec::Taille
        );
        assert!(reponse(250).acceptee() && reponse(251).acceptee());
        assert!(!reponse(550).acceptee() && !reponse(354).acceptee());
    }
}
