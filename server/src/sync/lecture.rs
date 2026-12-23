mod brouillons;
mod deplacement;
mod dossiers;
mod envois;
pub(crate) use envois::tester_relais;
mod operations;
mod original;
mod parties;
mod recherche;
pub(crate) use dossiers::Amenagement;
pub(crate) use recherche::DossierEnLigne;

use std::{
    collections::{BTreeMap, HashMap},
    sync::Arc,
};

use async_imap::imap_proto::{AttributeValue, Response};
use tokio::{
    sync::{Mutex, Notify, OwnedMutexGuard},
    time::timeout,
};

use super::{
    Context, Priorite, Synchronizer, Tour,
    imap::{COMMAND_TIMEOUT, Coupure, Refus, Regeneration, command},
};
use crate::{Error, admin::ImapSession, lecture::Cle};

#[derive(Clone)]
pub(crate) struct Lecteur {
    context: Arc<Context>,
}

// L’import IMAP et les commandes HTTP réveillent le même travailleur par boîte.
#[derive(Default)]
pub(super) struct Ordonnanceur {
    ecritures: Mutex<HashMap<i64, Arc<Mutex<()>>>>,
    files: std::sync::Mutex<HashMap<i64, Arc<Notify>>>,
}

impl Synchronizer {
    pub(crate) fn lecteur(&self) -> Lecteur {
        let lecteur = Lecteur::pour(&self.context);
        lecteur.reprendre();
        lecteur
    }
}

impl Lecteur {
    pub(super) fn pour(context: &Arc<Context>) -> Self {
        Self {
            context: context.clone(),
        }
    }

    /// Place d’un travail dans l’ordre des travaux IMAP du compte : une lecture passe
    /// avant un préchargement, qui passe avant l’indexation de l’historique.
    pub(crate) async fn tour(&self, compte: i64, priorite: Priorite) -> Tour {
        self.context.priorites.tour(compte, priorite).await
    }

    pub(crate) async fn ecriture(&self, compte: i64) -> OwnedMutexGuard<()> {
        let verrou = self
            .context
            .operations
            .ecritures
            .lock()
            .await
            .entry(compte)
            .or_default()
            .clone();
        verrou.lock_owned().await
    }

    // Ouvre le dossier et rend sa génération. Un dossier refusé n’existe plus.
    async fn ouvrir(
        &self,
        compte: i64,
        chemin: &str,
        ecriture: bool,
    ) -> Result<(ImapSession, Option<u32>), Error> {
        let mut session = self
            .context
            .reconnect(compte)
            .await
            .map_err(|_| "Messagerie indisponible.")?;
        let choix = if ecriture {
            timeout(COMMAND_TIMEOUT, session.select(chemin)).await?
        } else {
            timeout(COMMAND_TIMEOUT, session.examine(chemin)).await?
        };
        let dossier = match choix {
            Err(async_imap::error::Error::No(_) | async_imap::error::Error::Bad(_)) => {
                return Err(Refus.into());
            }
            autre => autre?,
        };
        Ok((session, dossier.uid_validity))
    }

    async fn session(
        &self,
        compte: i64,
        generation: u32,
        chemin: &str,
        ecriture: bool,
    ) -> Result<ImapSession, Error> {
        let (session, actuelle) = self.ouvrir(compte, chemin, ecriture).await?;
        // Une autre génération désigne d’autres lettres sous les mêmes UID.
        if actuelle != Some(generation) {
            return Err(Regeneration.into());
        }
        Ok(session)
    }

    /// Lettre entière, laissée non lue. Une lecture coupée par la messagerie se rejoue une
    /// fois sur une nouvelle connexion : GreenMail, par exemple, ferme la session qui lit
    /// quand une autre change au même instant les indicateurs du dossier.
    pub(crate) async fn contenu(
        &self,
        compte: i64,
        cle: Cle,
        chemin: &str,
    ) -> Result<Option<Vec<u8>>, Error> {
        match self.lire(compte, cle, chemin).await {
            Err(erreur) if erreur.is::<Coupure>() => self.lire(compte, cle, chemin).await,
            lu => lu,
        }
    }

    async fn lire(&self, compte: i64, cle: Cle, chemin: &str) -> Result<Option<Vec<u8>>, Error> {
        let mut session = self.session(compte, cle.generation, chemin, false).await?;
        let mut body = None;
        command(
            &mut session,
            &format!("UID FETCH {} (UID BODY.PEEK[])", cle.uid),
            |reply| {
                if let Some(bytes) = attributs(reply, cle.uid).and_then(|attrs| {
                    attrs.iter().find_map(|attr| match attr {
                        AttributeValue::BodySection {
                            section: None,
                            data: Some(bytes),
                            ..
                        } => Some(bytes),
                        _ => None,
                    })
                }) {
                    body = Some(bytes.to_vec());
                }
                Ok(())
            },
        )
        .await?;
        Ok(body)
    }

    pub(crate) async fn marquer(
        &self,
        compte: i64,
        generation: u32,
        chemin: &str,
        uids: &[u32],
        drapeau: &str,
        valeur: bool,
    ) -> Result<BTreeMap<u32, bool>, Error> {
        let mut session = self.session(compte, generation, chemin, true).await?;
        let ids = ensemble(uids);
        let signe = if valeur { "+" } else { "-" };
        let commande = format!("UID STORE {ids} {signe}FLAGS ({drapeau})");
        let mut etats = BTreeMap::new();
        command(&mut session, &commande, |reponse| {
            if let Response::Fetch(_, attrs) = reponse
                && let Some(uid) = attrs.iter().find_map(|a| match a {
                    AttributeValue::Uid(uid) => Some(*uid),
                    _ => None,
                })
                && let Some(flags) = attrs.iter().find_map(|a| match a {
                    AttributeValue::Flags(flags) => Some(flags),
                    _ => None,
                })
            {
                etats.insert(
                    uid,
                    flags.iter().any(|f| f.eq_ignore_ascii_case(drapeau)) == valeur,
                );
            }
            Ok(())
        })
        .await?;
        Ok(etats)
    }
}

// Ensemble d’UID d’une commande IMAP.
fn ensemble(uids: &[u32]) -> String {
    uids.iter()
        .map(u32::to_string)
        .collect::<Vec<_>>()
        .join(",")
}

fn attributs<'a>(reply: &'a Response<'_>, uid: u32) -> Option<&'a [AttributeValue<'a>]> {
    let Response::Fetch(_, attrs) = reply else {
        return None;
    };
    attrs
        .iter()
        .any(|a| matches!(a,AttributeValue::Uid(id) if *id==uid))
        .then_some(attrs)
}
