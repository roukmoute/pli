use std::time::Duration;

use async_imap::imap_proto::{Response, Status};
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

// Les flux LIST/FETCH de la bibliothèque se terminent aussi sur NO ou sur EOF.
// Seule la réponse OK étiquetée permet de publier le lot ou d'avancer le repère de lecture.
// Elle est remise à `collect` avec les autres : son code annonce par exemple les UID d'une copie.
pub(super) async fn command(
    session: &mut ImapSession,
    command: &str,
    collect: impl FnMut(&Response<'_>) -> Result<(), Error>,
) -> Result<(), Error> {
    envoyer(session, command, None, collect).await
}

/// Commande suivie d’un littéral, envoyé lorsque le serveur y invite.
pub(super) async fn deposer(
    session: &mut ImapSession,
    command: &str,
    litteral: &[u8],
) -> Result<(), Error> {
    envoyer(session, command, Some(litteral), |_| Ok(())).await
}

async fn envoyer(
    session: &mut ImapSession,
    command: &str,
    litteral: Option<&[u8]>,
    mut collect: impl FnMut(&Response<'_>) -> Result<(), Error>,
) -> Result<(), Error> {
    timeout(COMMAND_TIMEOUT, async {
        let tag = session.run_command(command).await?;
        while let Some(reply) = session.read_response().await.map_err(rompue)? {
            match (reply.parsed(), litteral) {
                (
                    Response::Done {
                        tag: end, status, ..
                    },
                    _,
                ) if *end == tag => {
                    return match status {
                        Status::Ok => collect(reply.parsed()),
                        _ => Err(Refus.into()),
                    };
                }
                (Response::Continue { .. }, Some(litteral)) => {
                    let sortie = session.as_mut();
                    sortie.write_all(litteral).await?;
                    sortie.write_all(b"\r\n").await?;
                    sortie.flush().await?;
                }
                (response, _) => collect(response)?,
            }
        }
        Err(Coupure.into())
    })
    .await?
}
