//! Création et renommage de dossiers chez l’hébergeur.

use tokio::task::spawn_blocking;

use super::{Lecteur, deplacement::boite};
use crate::{
    Error,
    sync::{
        discovery,
        imap::{Refus, command},
        store,
    },
};

/// Changement de l’arborescence que la messagerie doit appliquer.
pub(crate) enum Amenagement {
    Creation(String),
    /// Le délimiteur borne les sous-dossiers renommés avec leur parent.
    Renommage {
        ancien: String,
        nouveau: String,
        delimiteur: Option<String>,
    },
}

impl Amenagement {
    fn commande(&self) -> Result<String, Refus> {
        Ok(match self {
            Self::Creation(chemin) => format!("CREATE {}", boite(chemin)?),
            Self::Renommage {
                ancien, nouveau, ..
            } => format!("RENAME {} {}", boite(ancien)?, boite(nouveau)?),
        })
    }

    // Certains serveurs acquittent un renommage qu’ils n’appliquent pas :
    // seule la liste relue fait foi.
    fn constate(&self, chemins: &[&str]) -> bool {
        match self {
            Self::Creation(chemin) => chemins.contains(&chemin.as_str()),
            Self::Renommage {
                ancien, nouveau, ..
            } => chemins.contains(&nouveau.as_str()) && !chemins.contains(&ancien.as_str()),
        }
    }
}

impl Lecteur {
    /// Fait appliquer le changement par la messagerie, puis relit ses dossiers.
    /// L’appelant détient l’écriture du compte.
    pub(crate) async fn amenager(
        &self,
        compte: i64,
        amenagement: Amenagement,
    ) -> Result<(), Error> {
        let mut session = self
            .context
            .reconnect(compte)
            .await
            .map_err(|_| "Messagerie indisponible.")?;
        command(&mut session, &amenagement.commande()?, |_| Ok(())).await?;
        let decouverte = discovery::discover(&mut session).await?;
        let chemins: Vec<&str> = decouverte
            .folders
            .iter()
            .map(|dossier| dossier.remote_path.as_str())
            .collect();
        let constate = amenagement.constate(&chemins);
        let db = self.context.db.clone();
        spawn_blocking(move || -> Result<(), Error> {
            let mut writer = db.writer()?;
            // Renommé sur place, un dossier garde son identifiant et ses lettres.
            if constate
                && let Amenagement::Renommage {
                    ancien,
                    nouveau,
                    delimiteur,
                } = &amenagement
            {
                store::rename(&writer, compte, ancien, nouveau, delimiteur.as_deref())?;
            }
            store::save(&mut writer, compte, &decouverte)
        })
        .await??;
        if constate { Ok(()) } else { Err(Refus.into()) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ecrit_la_commande_avec_des_noms_entre_guillemets() {
        let creation = Amenagement::Creation("Projets.Devis \"2026\"".into());
        assert_eq!(
            creation.commande().unwrap(),
            r#"CREATE "Projets.Devis \"2026\"""#
        );
        let renommage = |ancien: &str, nouveau: &str| Amenagement::Renommage {
            ancien: ancien.into(),
            nouveau: nouveau.into(),
            delimiteur: Some(".".into()),
        };
        assert_eq!(
            renommage("Projets.Devis", "Projets.Factures")
                .commande()
                .unwrap(),
            r#"RENAME "Projets.Devis" "Projets.Factures""#
        );
        // Un saut de ligne ouvrirait une autre commande.
        assert!(
            Amenagement::Creation("A\r\nx LOGOUT".into())
                .commande()
                .is_err()
        );
        assert!(renommage("A\nB", "C").commande().is_err());
        assert!(renommage("A", "B\rC").commande().is_err());
    }

    #[test]
    fn ne_croit_que_la_liste_relue() {
        let creation = Amenagement::Creation("Projets".into());
        assert!(creation.constate(&["INBOX", "Projets"]));
        assert!(!creation.constate(&["INBOX", "Projets.Devis"]));
        let renommage = Amenagement::Renommage {
            ancien: "Devis".into(),
            nouveau: "Factures".into(),
            delimiteur: None,
        };
        assert!(renommage.constate(&["INBOX", "Factures"]));
        // Ancien nom encore listé ou nouveau nom absent : rien n’a changé.
        assert!(!renommage.constate(&["INBOX", "Factures", "Devis"]));
        assert!(!renommage.constate(&["INBOX", "Devis"]));
        assert!(!renommage.constate(&["INBOX"]));
    }
}
