//! Dépôt des brouillons enregistrés dans le dossier Brouillons de la messagerie.

use async_imap::imap_proto::{MailboxDatum, Response};

use super::{
    Lecteur,
    deplacement::{boite, retirer},
    ensemble,
    operations::sqlite,
};
use crate::{
    Error,
    brouillons::{Attente, EN_TETE, conclure, prochain},
    sync::imap::{Refus, command, deposer},
};

impl Lecteur {
    /// Dépose chaque brouillon enregistré depuis son dernier dépôt. L’appelant
    /// détient l’écriture du compte.
    pub(super) async fn deposer_brouillons(&self, compte: i64) -> Result<(), Error> {
        let db = &self.context.db;
        while let Some(attente) = sqlite(db, move |db| prochain(db, compte)).await? {
            let issue = match &attente.dossier {
                None => "sans_dossier",
                Some(chemin) => match self.remplacer(compte, chemin, &attente).await {
                    Ok(()) => "depose",
                    Err(refus) if refus.is::<Refus>() => "refuse",
                    Err(panne) => return Err(panne),
                },
            };
            sqlite(db, move |db| conclure(db, compte, &attente, issue)).await?;
        }
        Ok(())
    }

    // Dépose la lettre du brouillon, puis retire les copies qu’elle remplace.
    // Une coupure entre les deux laisse deux copies : le dépôt suivant les retire.
    async fn remplacer(&self, compte: i64, chemin: &str, attente: &Attente) -> Result<(), Error> {
        let (mut session, _) = self.ouvrir(compte, chemin, true).await?;
        let mut anciennes = Vec::new();
        let recherche = format!("UID SEARCH HEADER {EN_TETE} {}", attente.id);
        command(&mut session, &recherche, |reponse| {
            if let Response::MailboxData(MailboxDatum::Search(uids)) = reponse {
                anciennes.extend(uids.iter().copied());
            }
            Ok(())
        })
        .await?;
        if let Some(lettre) = &attente.lettre {
            let depot = format!(
                "APPEND {} (\\Draft \\Seen) {{{}}}",
                boite(chemin)?,
                lettre.len()
            );
            deposer(&mut session, &depot, lettre).await?;
        }
        if anciennes.is_empty() {
            return Ok(());
        }
        // Sans effacement ciblé, les anciennes copies restent marquées supprimées.
        match retirer(&mut session, &ensemble(&anciennes)).await {
            Err(panne) if !panne.is::<Refus>() => Err(panne),
            _ => Ok(()),
        }
    }
}
