use super::{COMMAND_TIMEOUT, Context, Error, ImapSession, Mailbox, actualiser};
use crate::sync::imap::{Coupure, fermee};
use async_imap::{
    extensions::idle::IdleResponse, imap_proto::Response, types::UnsolicitedResponse,
};
use std::{sync::Arc, time::Duration};
use tokio::{
    sync::{broadcast, watch},
    time::{Instant, sleep, sleep_until, timeout},
};

const SONDAGE: Duration = Duration::from_secs(5);
const DOSSIERS: Duration = Duration::from_secs(3 * 60);
/// Une veille coupée par la messagerie se rouvre aussitôt, sans arrêter l’import en cours.
/// Une nouvelle coupure dans ce délai fait reprendre plus tard la synchronisation entière.
const REOUVERTURE: Duration = Duration::from_secs(30);

mod drapeaux;
pub(super) use drapeaux::verifier;

enum Reveil {
    Reception,
    Indicateurs,
    Visite(i64),
    Dossiers,
}
type Visites = broadcast::Receiver<(i64, i64)>;

async fn visite(visites: &mut Visites, compte: i64) -> Reveil {
    loop {
        match visites.recv().await {
            Ok((id, dossier)) if id == compte => return Reveil::Visite(dossier),
            Ok(_) => continue,
            Err(_) => return Reveil::Dossiers,
        }
    }
}

// Plusieurs notifications peuvent précéder l’accord IDLE ou la fin de DONE.
// Un changement de drapeaux demande aussi de relire les UID déjà connus.
fn annonces_en_attente(reponses: impl Iterator<Item = UnsolicitedResponse>) -> Option<Reveil> {
    let mut raison = None;
    for reponse in reponses {
        match reponse {
            UnsolicitedResponse::Expunge(_) => raison = Some(Reveil::Indicateurs),
            UnsolicitedResponse::Other(d) if matches!(d.parsed(), Response::Fetch(..)) => {
                raison = Some(Reveil::Indicateurs);
            }
            UnsolicitedResponse::Exists(_) | UnsolicitedResponse::Recent(_) if raison.is_none() => {
                raison = Some(Reveil::Reception);
            }
            _ => {}
        }
    }
    raison
}

// Pendant le premier import, une annonce IDLE manquée ne doit pas laisser
// les arrivées derrière un lot ancien. Le serveur garde sa veille dès la fin du lot.
async fn sonder_pendant_import(fin: &mut watch::Receiver<bool>) {
    if timeout(SONDAGE, fin.wait_for(|termine| *termine))
        .await
        .is_ok()
    {
        std::future::pending::<()>().await;
    }
}

async fn attendre(
    session: ImapSession,
    idle: bool,
    visites: &mut Visites,
    compte: i64,
    echeance: Instant,
    fin_import: &mut watch::Receiver<bool>,
) -> Result<(ImapSession, Reveil), Error> {
    if !idle {
        let raison = tokio::select! {
            _=sleep_until(echeance)=>Reveil::Dossiers,
            v=visite(visites,compte)=>v,
            _=sleep(SONDAGE)=>Reveil::Reception,
        };
        return Ok((session, raison));
    }
    let spontanees = session.unsolicited_responses.clone();
    let mut veille = session.idle();
    timeout(COMMAND_TIMEOUT, veille.init())
        .await?
        .map_err(fermee)?;
    let raison = if let Some(reveil) =
        annonces_en_attente(std::iter::from_fn(|| spontanees.try_recv().ok()))
    {
        reveil
    } else {
        let (attente, _interruption) = veille.wait();
        tokio::select! {
            _=sleep_until(echeance)=>Reveil::Dossiers,
            v=visite(visites,compte)=>v,
            _=sonder_pendant_import(fin_import)=>Reveil::Reception,
            resultat=attente=>match resultat.map_err(fermee)? {
                // Le flux de la veille s’est arrêté : la messagerie a fermé la connexion.
                IdleResponse::ManualInterrupt=>return Err(Coupure.into()),
                IdleResponse::NewData(data)=>match data.parsed(){
                    Response::Fetch(..) | Response::Expunge(_)=>Reveil::Indicateurs,
                    _=>Reveil::Reception,
                },
                IdleResponse::Timeout=>Reveil::Reception,
            }
        }
    };
    let session = timeout(COMMAND_TIMEOUT, veille.done())
        .await?
        .map_err(fermee)?;
    Ok((session, raison))
}

/// Où en est la veille, d’une connexion à la suivante.
struct Suivi {
    debuts: Vec<u32>,
    echeance: Instant,
    visites: Visites,
    fin_import: watch::Receiver<bool>,
}

pub(super) async fn suivre(
    context: &Arc<Context>,
    dossiers: &[Mailbox],
    inbox: usize,
    idle: bool,
    fin_import: watch::Receiver<bool>,
) -> Result<(), Error> {
    let compte = dossiers[inbox].account;
    let visites = context.db.visites().subscribe();
    if !idle {
        sleep(SONDAGE).await;
    }
    let mut suivi = Suivi {
        debuts: dossiers.iter().map(|d| d.next).collect(),
        echeance: Instant::now() + DOSSIERS,
        visites,
        fin_import,
    };
    let mut reouverte: Option<Instant> = None;
    loop {
        let imap = context
            .reconnect(compte)
            .await
            .map_err(|_| "Connexion IMAP à reprendre.")?;
        match veiller(context, imap, dossiers, inbox, idle, &mut suivi).await {
            // GreenMail, par exemple, coupe la veille quand une livraison croise la fin d’IDLE.
            Err(erreur)
                if erreur.is::<Coupure>()
                    && reouverte.is_none_or(|fois| fois.elapsed() >= REOUVERTURE) =>
            {
                tracing::info!(
                    account_id = compte,
                    "Veille IMAP coupée par la messagerie : nouvelle connexion"
                );
                reouverte = Some(Instant::now());
            }
            autre => return autre,
        }
    }
}

async fn veiller(
    context: &Arc<Context>,
    mut imap: ImapSession,
    dossiers: &[Mailbox],
    inbox: usize,
    idle: bool,
    suivi: &mut Suivi,
) -> Result<(), Error> {
    let compte = dossiers[inbox].account;
    let mut raison = Reveil::Reception;
    loop {
        let annonces = annonces_en_attente(std::iter::from_fn(|| {
            imap.unsolicited_responses.try_recv().ok()
        }));
        for (index, dossier) in dossiers.iter().enumerate().filter(|(i, _)| *i != inbox) {
            if matches!(raison, Reveil::Dossiers)
                || matches!(raison,Reveil::Visite(id) if id==dossier.folder)
            {
                suivi.debuts[index] =
                    actualiser(context, &mut imap, dossier, suivi.debuts[index]).await?;
                drapeaux::verifier(&context.db, &mut imap, dossier).await?;
                context.etat.verifie(compte, dossier.folder);
            }
        }
        if matches!(raison, Reveil::Dossiers) {
            suivi.echeance = Instant::now() + DOSSIERS;
        }
        // Une arrivée pendant FETCH peut avoir été signalée dans la réponse de cette
        // commande. En IDLE, le serveur ne la répétera pas forcément. Relever UIDNEXT
        // après chaque lot jusqu’à avoir rejoint la boîte avant de se mettre en veille.
        loop {
            let debut = suivi.debuts[inbox];
            suivi.debuts[inbox] = actualiser(context, &mut imap, &dossiers[inbox], debut).await?;
            if !idle || suivi.debuts[inbox] == debut {
                break;
            }
        }
        context.etat.verifie(compte, dossiers[inbox].folder);
        if matches!(raison, Reveil::Dossiers | Reveil::Indicateurs)
            || matches!(annonces, Some(Reveil::Indicateurs))
        {
            drapeaux::verifier(&context.db, &mut imap, &dossiers[inbox]).await?;
        }
        (imap, raison) = attendre(
            imap,
            idle,
            &mut suivi.visites,
            compte,
            suivi.echeance,
            &mut suivi.fin_import,
        )
        .await?;
    }
}
