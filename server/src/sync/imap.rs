use std::time::Duration;

use async_imap::imap_proto::{MailboxDatum, Response, Status};
use tokio::{io::AsyncWriteExt, time::timeout};

use crate::{Error, admin::ImapSession};

pub(super) const COMMAND_TIMEOUT: Duration = Duration::from_secs(15);

/// Réponse définitive du serveur : rejouer la même commande ne changerait rien.
#[derive(Debug)]
pub(super) struct Refus;

impl std::fmt::Display for Refus {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Commande IMAP refusée.")
    }
}

impl std::error::Error for Refus {}

/// La messagerie a renuméroté le dossier : les UID enregistrés désignent peut-être
/// d’autres lettres. Rien ne leur est appliqué avant la reconstruction du dossier.
#[derive(Debug)]
pub(super) struct Regeneration;

impl std::fmt::Display for Regeneration {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("La génération IMAP du dossier a changé.")
    }
}

impl std::error::Error for Regeneration {}

/// La messagerie a fermé la connexion avant la fin de sa réponse. Une lecture, qui ne
/// change rien sur la messagerie, peut se rejouer sur une nouvelle connexion.
#[derive(Debug)]
pub(super) struct Coupure;

impl std::fmt::Display for Coupure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Commande IMAP interrompue.")
    }
}

impl std::error::Error for Coupure {}

// Un flux TLS arrêté sans annonce de fin est, lui aussi, une connexion fermée.
fn rompue(erreur: std::io::Error) -> Error {
    if erreur.kind() == std::io::ErrorKind::UnexpectedEof {
        Coupure.into()
    } else {
        erreur.into()
    }
}

/// Une veille perdue, arrêtée sans annonce de fin ou qui reçoit une réponse illisible ne
/// sert plus : la bibliothèque le signale par `ConnectionLost` ou par une erreur
/// d’entrée-sortie, et l’une comme l’autre est une coupure. GreenMail, par exemple, mêle
/// parfois en une ligne deux réponses écrites au même instant.
pub(super) fn fermee(erreur: async_imap::error::Error) -> Error {
    match erreur {
        async_imap::error::Error::ConnectionLost | async_imap::error::Error::Io(_) => {
            Coupure.into()
        }
        autre => autre.into(),
    }
}

// Les flux LIST/FETCH de la bibliothèque se terminent aussi sur NO ou sur EOF.
// Seule la réponse OK étiquetée permet de publier le lot ou d'avancer le repère de lecture.
// Elle est remise à `collect` avec les autres : son code annonce par exemple les UID d'une copie.
pub(super) async fn command(
    session: &mut ImapSession,
    command: &str,
    collect: impl FnMut(&Response<'_>) -> Result<(), Error>,
) -> Result<(), Error> {
    envoyer(session, command, &[], collect).await
}

/// Commande suivie d’un littéral, envoyé lorsque le serveur y invite.
pub(super) async fn deposer(
    session: &mut ImapSession,
    command: &str,
    litteral: &[u8],
) -> Result<(), Error> {
    envoyer(session, command, &[litteral], |_| Ok(())).await
}

/// Élément d’un critère de recherche : un mot de la syntaxe IMAP, ou une valeur saisie.
pub(crate) enum Jeton {
    Mot(String),
    Valeur(String),
}

/// UID des lettres du dossier sélectionné qui répondent à tous les critères. Une valeur
/// ASCII part entre guillemets ; les autres partent en littéral, en UTF-8 annoncé.
pub(super) async fn rechercher(
    session: &mut ImapSession,
    jetons: &[Jeton],
) -> Result<Vec<u32>, Error> {
    let utf8 = jetons
        .iter()
        .any(|jeton| matches!(jeton, Jeton::Valeur(valeur) if !valeur.is_ascii()));
    let debut = if utf8 {
        "UID SEARCH CHARSET UTF-8"
    } else {
        "UID SEARCH"
    };
    // Le premier morceau est la commande ; chaque littéral ouvre le morceau suivant.
    let mut morceaux = vec![debut.as_bytes().to_vec()];
    for jeton in jetons {
        let texte = match jeton {
            Jeton::Mot(mot) => format!(" {mot}"),
            Jeton::Valeur(valeur) if valeur.is_ascii() => {
                format!(" \"{}\"", valeur.replace('\\', "\\\\").replace('"', "\\\""))
            }
            Jeton::Valeur(valeur) => format!(" {{{}}}", valeur.len()),
        };
        morceaux
            .last_mut()
            .expect("commande")
            .extend(texte.as_bytes());
        if let Jeton::Valeur(valeur) = jeton
            && !valeur.is_ascii()
        {
            morceaux.push(valeur.as_bytes().to_vec());
        }
    }
    let commande = String::from_utf8(morceaux.remove(0))?;
    let suites = morceaux.iter().map(Vec::as_slice).collect::<Vec<_>>();
    let mut uids = Vec::new();
    envoyer(session, &commande, &suites, |reponse| {
        if let Response::MailboxData(MailboxDatum::Search(trouves)) = reponse {
            uids.extend_from_slice(trouves);
        }
        Ok(())
    })
    .await?;
    Ok(uids)
}

// Chaque invitation du serveur reçoit le morceau suivant : un littéral, suivi de la fin de
// la commande ou du littéral d’après.
async fn envoyer(
    session: &mut ImapSession,
    command: &str,
    suites: &[&[u8]],
    mut collect: impl FnMut(&Response<'_>) -> Result<(), Error>,
) -> Result<(), Error> {
    timeout(COMMAND_TIMEOUT, async {
        let tag = session.run_command(command).await?;
        let mut suites = suites.iter();
        while let Some(reply) = session.read_response().await.map_err(rompue)? {
            match reply.parsed() {
                Response::Done {
                    tag: end, status, ..
                } if *end == tag => {
                    return match status {
                        Status::Ok => collect(reply.parsed()),
                        _ => Err(Refus.into()),
                    };
                }
                Response::Continue { .. } if let Some(suite) = suites.next() => {
                    let sortie = session.as_mut();
                    sortie.write_all(suite).await?;
                    sortie.write_all(b"\r\n").await?;
                    sortie.flush().await?;
                }
                response => collect(response)?,
            }
        }
        Err(Coupure.into())
    })
    .await?
}
