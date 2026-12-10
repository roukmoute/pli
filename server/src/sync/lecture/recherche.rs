use std::time::Duration;

use tokio::time::timeout;

use super::{
    super::imap::{COMMAND_TIMEOUT, Jeton, rechercher},
    Lecteur, Priorite,
};
use crate::Error;

/// Dossier à parcourir en ligne, dans la génération que Pli connaît.
pub(crate) struct DossierEnLigne {
    pub chemin: String,
    pub generation: u32,
}

impl Lecteur {
    /// UID trouvés par la messagerie dans chaque dossier, sur une seule connexion et au
    /// rang d’une lecture. Un dossier renuméroté ou disparu depuis sa synchronisation ne
    /// rend rien : ses UID désigneraient d’autres lettres.
    pub(crate) async fn chercher(
        &self,
        compte: i64,
        dossiers: &[DossierEnLigne],
        criteres: &[Jeton],
    ) -> Result<Vec<Vec<u32>>, Error> {
        let _tour = self.tour(compte, Priorite::Lecture).await;
        let mut session = self
            .context
            .reconnect(compte)
            .await
            .map_err(|_| "Messagerie indisponible.")?;
        let mut trouves = Vec::with_capacity(dossiers.len());
        for dossier in dossiers {
            let uids = match timeout(COMMAND_TIMEOUT, session.examine(&dossier.chemin)).await? {
                Ok(examen) if examen.uid_validity == Some(dossier.generation) => {
                    rechercher(&mut session, criteres).await?
                }
                Ok(_) | Err(async_imap::error::Error::No(_) | async_imap::error::Error::Bad(_)) => {
                    Vec::new()
                }
                Err(erreur) => return Err(erreur.into()),
            };
            trouves.push(uids);
        }
        let _ = timeout(Duration::from_secs(1), session.logout()).await;
        Ok(trouves)
    }
}
