//! La soumission SMTP et le classement IMAP reprennent à des étapes distinctes.

use super::{Amenagement, Lecteur, deplacement::boite, operations::sqlite};
use crate::{
    Error,
    admin::{self, ImapSession, Profile, TlsMode},
    brouillons::envoi::{self, Echec, Etape, Issue, Reponse, Travail},
    sync::{
        imap::{command, deposer},
        import, messages,
    },
};
use async_imap::imap_proto::{MailboxDatum, Response};
use lettre::{
    Address,
    transport::smtp::{
        Error as ErreurSmtp,
        authentication::{Credentials, Mechanism},
        client::{AsyncSmtpConnection, TlsParameters},
        commands::{Data, Mail, Rcpt, Rset},
        extension::{ClientId, Extension, MailBodyParameter, MailParameter, ServerInfo},
    },
};
use rusqlite::OptionalExtension;
use std::{error::Error as _, time::Duration};
use tokio::time::timeout;

/// Délai de réponse du relais à une commande, puis à la remise de la lettre.
const COMMANDE: Duration = Duration::from_secs(120);
const REMISE: Duration = Duration::from_secs(300);

/// Refus du relais : son code et son texte. Sans code, le relais s’est tu ou la
/// connexion est tombée.
type Refus = Option<(u16, String)>;

async fn relayer<T>(
    delai: Duration,
    echange: impl Future<Output = Result<T, ErreurSmtp>>,
) -> Result<T, Refus> {
    match timeout(delai, echange).await {
        Ok(Ok(reponse)) => Ok(reponse),
        Ok(Err(e)) => Err(e.status().map(|code| {
            let texte = e.source().map(ToString::to_string).unwrap_or_default();
            (code.into(), texte)
        })),
        Err(_) => Err(None),
    }
}

// Sans code, la soumission n’a pas abouti avant la remise de la lettre : elle se retente.
fn refus(refus: Refus, etape: Etape, reponses: Vec<Reponse>) -> Issue {
    let echec = refus.map_or(Echec::Temporaire, |(code, _)| Echec::classer(code, etape));
    Issue::Refusee(echec, reponses)
}

/// Paramètres de MAIL FROM qu’exigent les adresses et le contenu. Sans l’extension
/// nécessaire, le relais ne peut pas prendre la lettre.
fn parametres(info: &ServerInfo, t: &Travail) -> Option<Vec<MailParameter>> {
    let mut adresses = std::iter::once(&t.adresse).chain(&t.destinataires);
    [
        (
            adresses.any(|a| !a.is_ascii()),
            Extension::SmtpUtfEight,
            MailParameter::SmtpUtfEight,
        ),
        (
            !t.mime.is_ascii(),
            Extension::EightBitMime,
            MailParameter::Body(MailBodyParameter::EightBitMime),
        ),
    ]
    .into_iter()
    .filter(|(requis, ..)| *requis)
    .map(|(_, extension, parametre)| info.supports_feature(extension).then_some(parametre))
    .collect()
}

/// Vérifie exactement le chemin de soumission, sans commencer de transaction SMTP.
pub(crate) async fn tester_relais(profil: &Profile, adresse: String, secret: String) -> bool {
    matches!(
        timeout(Duration::from_secs(12), connecter(profil, adresse, secret)).await,
        Ok(Ok(_))
    )
}

async fn connecter(
    profil: &Profile,
    adresse: String,
    secret: String,
) -> Result<AsyncSmtpConnection, Refus> {
    let destinations = admin::destinations(profil, &profil.smtp)
        .await
        .map_err(|_| None)?;
    relayer(
        COMMANDE,
        ouvrir_relais(profil, &destinations, adresse, secret),
    )
    .await
}

// Connexion authentifiée au relais du compte, chiffrée dès l’ouverture ou après STARTTLS.
async fn ouvrir_relais(
    profil: &Profile,
    destinations: &[std::net::SocketAddr],
    adresse: String,
    secret: String,
) -> Result<AsyncSmtpConnection, ErreurSmtp> {
    let ep = &profil.smtp;
    let mut tls = TlsParameters::builder(ep.host.clone());
    if profil.local_test {
        // identifiants valide le profil de recette et ses deux adresses de bouclage.
        tls = tls
            .dangerous_accept_invalid_certs(true)
            .dangerous_accept_invalid_hostnames(true);
    }
    let tls = tls.build()?;
    let nom = ClientId::default();
    let implicite = matches!(ep.tls, TlsMode::Implicit);
    let mut relais = AsyncSmtpConnection::connect_tokio1(
        destinations,
        Some(Duration::from_secs(30)),
        &nom,
        implicite.then(|| tls.clone()),
        None,
    )
    .await?;
    if !implicite {
        relais.starttls(tls, &nom).await?;
    }
    relais
        .auth(
            &[Mechanism::Plain, Mechanism::Login],
            &Credentials::new(adresse, secret),
        )
        .await?;
    Ok(relais)
}

async fn rechercher(session: &mut ImapSession, id: &str) -> Result<Option<u32>, Error> {
    let mut uid = None;
    command(
        session,
        &format!(
            "UID SEARCH HEADER Message-ID {}",
            boite(&format!("<{id}>"))?
        ),
        |r| {
            if let Response::MailboxData(MailboxDatum::Search(ids)) = r {
                uid = ids.first().copied();
            }
            Ok(())
        },
    )
    .await?;
    Ok(uid)
}

// Une réponse automatique n’a qu’un destinataire. Préférer MAIL FROM:<> (RFC 3834).
// Certains relais de soumission refusent cet expéditeur ou répondent 503 au RCPT
// qui suit. Dans ces deux cas seulement, reprendre avec la boîte authentifiée, avant DATA.
fn reessayer_avec_boite(automatique: bool, etape: Etape, refus: &Refus) -> bool {
    automatique
        && matches!(
            (etape, refus),
            (Etape::Expediteur, Some((500..=599, _))) | (Etape::Destinataire, Some((503, _)))
        )
}

async fn enveloppe(
    relais: &mut AsyncSmtpConnection,
    de: Option<Address>,
    parametres: Vec<MailParameter>,
    destinataires: &[Address],
) -> Result<Vec<Reponse>, (Etape, Refus, Vec<Reponse>)> {
    let retour_vide = de.is_none();
    relayer(COMMANDE, relais.command(Mail::new(de, parametres)))
        .await
        .map_err(|r| (Etape::Expediteur, r, Vec::new()))?;
    let mut reponses = Vec::new();
    for destinataire in destinataires {
        let rcpt = Rcpt::new(destinataire.clone(), Vec::new());
        let (code, texte) = match relayer(COMMANDE, relais.command(rcpt)).await {
            Ok(r) => (r.code().into(), r.message().collect::<Vec<_>>().join(" ")),
            Err(Some((503, texte))) if retour_vide => {
                return Err((Etape::Destinataire, Some((503, texte)), reponses));
            }
            Err(Some(refus)) => refus,
            Err(None) => return Err((Etape::Destinataire, None, reponses)),
        };
        reponses.push(Reponse {
            adresse: destinataire.to_string(),
            code,
            texte,
        });
    }
    Ok(reponses)
}

impl Lecteur {
    // Soumet la lettre destinataire par destinataire. Une coupure avant la remise de la
    // lettre se retente ; après, sans réponse du relais, l’envoi est à vérifier.
    async fn soumettre_lettre(
        &self,
        compte: i64,
        t: &Travail,
        (expediteur, destinataires): (Address, Vec<Address>),
        mut relais: AsyncSmtpConnection,
    ) -> Result<Issue, Error> {
        let Some(parametres) = parametres(relais.server_info(), t) else {
            return Ok(Issue::Refusee(Echec::Definitive, Vec::new()));
        };
        let de = (!t.automatique).then(|| expediteur.clone());
        let mut resultat = enveloppe(&mut relais, de, parametres.clone(), &destinataires).await;
        if let Err((etape, r, _)) = &resultat
            && reessayer_avec_boite(t.automatique, *etape, r)
        {
            if let Err(r) = relayer(COMMANDE, relais.command(Rset)).await {
                return Ok(refus(r, Etape::Expediteur, Vec::new()));
            }
            resultat = enveloppe(&mut relais, Some(expediteur), parametres, &destinataires).await;
        }
        let reponses = match resultat {
            Ok(reponses) => reponses,
            Err((etape, r, reponses)) => return Ok(refus(r, etape, reponses)),
        };
        if !reponses.iter().any(Reponse::acceptee) {
            return Ok(Issue::Refusee(
                Echec::sans_destinataire(&reponses),
                reponses,
            ));
        }
        if let Err(r) = relayer(COMMANDE, relais.command(Data)).await {
            return Ok(refus(r, Etape::Donnees, reponses));
        }
        let id = t.id.clone();
        sqlite(&self.context.db, move |db| {
            envoi::donnees_envoyees(db, compte, &id)
        })
        .await?;
        Ok(match relayer(REMISE, relais.message(&t.mime)).await {
            Ok(_) => Issue::Acceptee(reponses),
            Err(None) => Issue::Incertaine(reponses),
            Err(r) => refus(r, Etape::Donnees, reponses),
        })
    }

    async fn soumettre(&self, compte: i64, t: &Travail) -> Result<(), Error> {
        let (serveur, adresse, secret) = self.context.identifiants(compte, true).await?;
        let enveloppe = (
            t.adresse.parse()?,
            t.destinataires
                .iter()
                .map(|a| a.parse())
                .collect::<Result<_, _>>()?,
        );
        let id = t.id.clone();
        if !sqlite(&self.context.db, move |db| {
            envoi::tentative(db, compte, &id)
        })
        .await?
        {
            return Ok(());
        }
        let issue = match connecter(&serveur.profile, adresse, secret).await {
            Ok(relais) => self.soumettre_lettre(compte, t, enveloppe, relais).await?,
            Err(r) => refus(r, Etape::Identification, Vec::new()),
        };
        // Les journaux gardent la classe du refus, jamais les adresses.
        match &issue {
            Issue::Refusee(echec, _) => tracing::warn!(
                account_id = compte,
                classe = echec.nom(),
                "Soumission refusée par le relais"
            ),
            Issue::Incertaine(_) => tracing::warn!(
                account_id = compte,
                "Envoi à vérifier : le relais n’a pas confirmé la remise"
            ),
            Issue::Acceptee(_) => {}
        }
        let id = t.id.clone();
        sqlite(&self.context.db, move |db| {
            envoi::conclure(db, compte, &id, &issue)
        })
        .await
    }

    // Cherche dans Envoyés la lettre d’un envoi à vérifier : retrouvée, elle a été acceptée.
    async fn verifier_envoi(&self, compte: i64, t: &Travail) -> Result<(), Error> {
        let db = &self.context.db;
        let id = t.id.clone();
        if !sqlite(db, move |db| envoi::reserver_verification(db, compte, &id)).await? {
            return Ok(());
        }
        let dossier = self.envoyes(compte).await?;
        let mut session = self
            .session(compte, dossier.validity, &dossier.path, false)
            .await?;
        if rechercher(&mut session, &t.message_id).await?.is_some() {
            let id = t.id.clone();
            sqlite(db, move |db| envoi::retrouve(db, compte, &id)).await?;
        }
        Ok(())
    }

    async fn envoyes(&self, compte: i64) -> Result<messages::Mailbox, Error> {
        let trouver = || {
            sqlite(&self.context.db, move |db| {
                let conn = db.reader()?;
                let id: Option<i64> = conn
                    .query_row(
                        "SELECT id FROM folders WHERE account_id=?1 AND role='sent'
                      AND uidnext IS NOT NULL ORDER BY id LIMIT 1",
                        [compte],
                        |r| r.get(0),
                    )
                    .optional()?;
                Ok(messages::mailboxes(&conn, compte)?
                    .into_iter()
                    .find(|b| Some(b.folder) == id))
            })
        };
        if let Some(boite) = trouver().await? {
            return Ok(boite);
        }
        // Un client peut avoir créé ou renommé le dossier depuis la dernière découverte.
        let mut session = self
            .context
            .reconnect(compte)
            .await
            .map_err(|_| "Messagerie indisponible.")?;
        self.context.discover(compte, &mut session).await?;
        if let Some(boite) = trouver().await? {
            return Ok(boite);
        }
        self.amenager(compte, Amenagement::Creation("Sent".into()))
            .await?;
        trouver()
            .await?
            .ok_or_else(|| "Dossier Envoyés indisponible.".into())
    }

    async fn copier_envoi(&self, compte: i64, t: &mut Travail) -> Result<(), Error> {
        let dossier = self.envoyes(compte).await?;
        let mut session = self
            .session(compte, dossier.validity, &dossier.path, true)
            .await?;
        let uid = match rechercher(&mut session, &t.message_id).await? {
            Some(uid) => uid,
            None => {
                // La copie personnelle conserve les Cci. Le relais n’a reçu que le MIME public.
                t.cci.append(&mut t.mime);
                let cmd = format!(
                    "APPEND {} (\\Seen) {{{}}}",
                    boite(&dossier.path)?,
                    t.cci.len()
                );
                deposer(&mut session, &cmd, &t.cci).await?;
                rechercher(&mut session, &t.message_id)
                    .await?
                    .ok_or("La copie attend sa confirmation.")?
            }
        };
        import::actualiser(&self.context, &mut session, &dossier, uid).await?;
        Ok(())
    }

    async fn classer_envoi(&self, compte: i64, t: &mut Travail) -> Result<(), Error> {
        let db = &self.context.db;
        let id = t.id.clone();
        if !sqlite(db, move |db| envoi::reserver_copie(db, compte, &id)).await? {
            return Ok(());
        }
        if self.copier_envoi(compte, t).await.is_ok() {
            let id = t.id.clone();
            if sqlite(db, move |db| envoi::classer(db, compte, &id))
                .await
                .is_ok()
            {
                return Ok(());
            }
        }
        let id = t.id.clone();
        sqlite(db, move |db| envoi::differer(db, compte, &id)).await
    }

    /// Traite les envois dus du compte. Rend le délai avant la prochaine soumission due,
    /// qu’il suffit d’attendre : une copie à classer, elle, est à reprendre.
    pub(super) async fn traiter_envois(&self, compte: i64) -> Result<Option<Duration>, Error> {
        let db = &self.context.db;
        while let Some(mut travail) = sqlite(db, move |db| envoi::prochain(db, compte)).await? {
            match travail.etat.as_str() {
                "en_attente" => self.soumettre(compte, &travail).await?,
                "incertain" => self.verifier_envoi(compte, &travail).await?,
                _ => self.classer_envoi(compte, &mut travail).await?,
            }
        }
        if sqlite(db, move |db| envoi::copies_a_reprendre(db, compte)).await? {
            return Err("Envois à reprendre.".into());
        }
        let reste = sqlite(db, move |db| envoi::prochaine_echeance(db, compte)).await?;
        Ok(reste.map(attente))
    }
}

/// Attente avant le prochain envoi programmé, `secondes` après maintenant : au moins une
/// seconde, pour ne pas tourner à vide sur une échéance déjà atteinte, et au plus dix, pour
/// rattraper une horloge qui saute.
fn attente(secondes: i64) -> Duration {
    Duration::from_secs(secondes.clamp(1, 10).unsigned_abs())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seule_une_enveloppe_vide_refusee_avant_data_peut_etre_reprise() {
        let refus = |code| Some((code, String::new()));
        for code in [500, 550, 599] {
            assert!(reessayer_avec_boite(true, Etape::Expediteur, &refus(code)));
            assert!(!reessayer_avec_boite(
                false,
                Etape::Expediteur,
                &refus(code)
            ));
            assert!(!reessayer_avec_boite(
                true,
                Etape::Destinataire,
                &refus(code)
            ));
        }
        assert!(reessayer_avec_boite(true, Etape::Destinataire, &refus(503)));
        assert!(!reessayer_avec_boite(true, Etape::Donnees, &refus(503)));
        assert!(!reessayer_avec_boite(true, Etape::Expediteur, &None));
        assert!(!reessayer_avec_boite(true, Etape::Expediteur, &refus(450)));
    }

    #[test]
    fn l_attente_d_un_envoi_programme_reste_entre_une_et_dix_secondes() {
        // Une échéance passée attend une seconde, une lointaine dix.
        for (secondes, attendue) in [(-30, 1), (4, 4), (10, 10), (600, 10)] {
            assert_eq!(
                attente(secondes),
                Duration::from_secs(attendue),
                "{secondes}"
            );
        }
    }

    fn relais(ehlo: &str) -> ServerInfo {
        ServerInfo::from_response(&ehlo.parse().unwrap()).unwrap()
    }

    fn travail(adresse: &str, destinataire: &str, mime: &[u8]) -> Travail {
        Travail {
            id: String::new(),
            automatique: false,
            etat: String::new(),
            message_id: String::new(),
            adresse: adresse.into(),
            destinataires: vec!["bob@recette.test".into(), destinataire.into()],
            cci: Vec::new(),
            mime: mime.into(),
        }
    }

    #[test]
    fn mail_from_ne_demande_que_les_extensions_qu_exige_la_lettre() {
        let complet = relais("250-banc\r\n250-8BITMIME\r\n250 SMTPUTF8\r\n");
        let simple = relais("250-banc\r\n250 AUTH PLAIN\r\n");
        let ascii = travail("alice@recette.test", "zoe@recette.test", b"Bonjour");
        assert_eq!(parametres(&complet, &ascii), Some(Vec::new()));
        assert_eq!(parametres(&simple, &ascii), Some(Vec::new()));
        let huit_bits = travail("alice@recette.test", "zoe@recette.test", "Été".as_bytes());
        assert_eq!(
            parametres(&complet, &huit_bits),
            Some(vec![MailParameter::Body(MailBodyParameter::EightBitMime)])
        );
        assert_eq!(parametres(&simple, &huit_bits), None);
        for lettre in [
            travail("zoé@recette.test", "zoe@recette.test", b"Bonjour"),
            travail("alice@recette.test", "zoé@recette.test", b"Bonjour"),
        ] {
            assert_eq!(
                parametres(&complet, &lettre),
                Some(vec![MailParameter::SmtpUtfEight])
            );
            assert_eq!(parametres(&simple, &lettre), None);
        }
    }
}
