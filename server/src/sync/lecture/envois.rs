//! La soumission SMTP et le classement IMAP reprennent à des étapes distinctes.

use super::{Amenagement, Lecteur, deplacement::boite, operations::sqlite};
use crate::{
    Error,
    admin::{ImapSession, Server, TlsMode},
    brouillons::envoi::{self, Travail},
    sync::{
        imap::{command, deposer},
        import, messages,
    },
};
use async_imap::imap_proto::{MailboxDatum, Response};
use lettre::{
    AsyncSmtpTransport, AsyncTransport, Tokio1Executor,
    address::Envelope,
    transport::smtp::{
        authentication::Credentials,
        client::{Tls, TlsParameters},
    },
};
use rusqlite::OptionalExtension;
use std::time::Duration;

fn relais(
    serveur: &Server,
    adresse: String,
    secret: String,
) -> Result<AsyncSmtpTransport<Tokio1Executor>, Error> {
    let ep = &serveur.profile.smtp;
    let mut tls = TlsParameters::builder(ep.host.clone());
    if serveur.profile.local_test {
        // identifiants valide le profil de recette et ses deux adresses de bouclage.
        tls = tls
            .dangerous_accept_invalid_certs(true)
            .dangerous_accept_invalid_hostnames(true);
    }
    let tls = tls.build()?;
    let tls = match ep.tls {
        TlsMode::Implicit => Tls::Wrapper(tls),
        TlsMode::Starttls => Tls::Required(tls),
    };
    Ok(
        AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(&ep.host)
            .port(ep.port)
            .tls(tls)
            .timeout(Some(Duration::from_secs(30)))
            .credentials(Credentials::new(adresse, secret))
            .build(),
    )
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

impl Lecteur {
    async fn soumettre(&self, compte: i64, t: &Travail) -> Result<(), Error> {
        let (serveur, adresse, secret) = self.context.identifiants(compte).await?;
        let relais = relais(&serveur, adresse, secret)?;
        let enveloppe = Envelope::new(
            Some(t.adresse.parse()?),
            t.destinataires
                .iter()
                .map(|a| a.parse())
                .collect::<Result<_, _>>()?,
        )?;
        let id = t.id.clone();
        if !sqlite(&self.context.db, move |db| {
            envoi::tentative(db, compte, &id)
        })
        .await?
        {
            return Ok(());
        }
        let resultat = match relais.send_raw(&enveloppe, &t.mime).await {
            Ok(_) => "accepte",
            Err(refus) if refus.status().is_some() => "refuse",
            Err(_) => "incertain",
        };
        let id = t.id.clone();
        sqlite(&self.context.db, move |db| {
            envoi::terminer_smtp(db, compte, &id, resultat)
        })
        .await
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

    pub(super) async fn traiter_envois(&self, compte: i64) -> Result<(), Error> {
        let db = &self.context.db;
        while let Some(mut travail) = sqlite(db, move |db| envoi::prochain(db, compte)).await? {
            if travail.etat == "en_attente" {
                self.soumettre(compte, &travail).await?
            } else {
                self.classer_envoi(compte, &mut travail).await?
            }
        }
        if sqlite(db, move |db| envoi::copies_en_attente(db, compte)).await? {
            return Err("Classement à reprendre.".into());
        }
        Ok(())
    }
}
