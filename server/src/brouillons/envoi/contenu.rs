//! Une seule enveloppe SMTP et un seul MIME, figés avec la version mise en file.

use std::{collections::HashSet, fs};

use ::lettre::Address;
use mail_builder::{
    headers::{Header, address::Address as Adresses},
    mime::MimePart,
};
use mail_parser::MessageParser;
use rusqlite::{Connection, OptionalExtension, params};

use super::Obstacle;
use crate::{
    Error,
    brouillons::{lettre, stockage::Brouillon},
    db::Database,
};

pub(super) struct Lettre {
    pub destinataires: Vec<String>,
    pub cci: Vec<u8>,
    pub mime: Vec<u8>,
}

/// `propres` sont les adresses des identités de la boîte : seule l’une d’elles signe.
pub(super) fn valider(
    b: &Brouillon,
    propres: &[String],
    sans_objet: bool,
) -> Result<Vec<String>, Obstacle> {
    let valide = |s: &str| lettre::postale(s) && s.parse::<Address>().is_ok();
    let propre = propres.iter().any(|p| p.eq_ignore_ascii_case(&b.identite));
    if !propre || !valide(&b.identite) {
        return Err(Obstacle::Identite);
    }
    let mut connus = HashSet::new();
    let mut enveloppe = Vec::new();
    for contact in b.destinataires.tous() {
        if !valide(&contact.address) {
            return Err(Obstacle::Destinataires);
        }
        if connus.insert(contact.address.to_lowercase()) {
            enveloppe.push(contact.address.clone());
        }
    }
    if enveloppe.is_empty() {
        return Err(Obstacle::Destinataires);
    }
    if b.objet.trim().is_empty() && !sans_objet {
        return Err(Obstacle::Objet);
    }
    Ok(enveloppe)
}

pub(super) fn source(
    db: &Connection,
    compte: i64,
    b: &Brouillon,
) -> Result<Option<Vec<u8>>, Error> {
    Ok(db
        .query_row(
            "SELECT source FROM draft_originals WHERE account_id=?1 AND draft_id=?2
         UNION ALL SELECT source FROM draft_forward_sources WHERE account_id=?1 AND draft_id=?2",
            params![compte, b.id],
            |r| r.get(0),
        )
        .optional()?)
}

fn cci(b: &Brouillon) -> Vec<u8> {
    let adresses = lettre::adresses(&b.destinataires.bcc);
    if adresses.is_empty() {
        return Vec::new();
    }
    let mut entete = b"Bcc: ".to_vec();
    Adresses::new_list(adresses).write_header(&mut entete, 5);
    entete
}

fn joindre_fichiers<'a>(
    db: &Database,
    b: &'a Brouillon,
    mut message: mail_builder::MessageBuilder<'a>,
) -> Result<mail_builder::MessageBuilder<'a>, Obstacle> {
    for piece in &b.pieces {
        if piece.etat != "complete" {
            return Err(Obstacle::Pieces);
        }
        let octets =
            fs::read(db.fichiers().join(&piece.emplacement)).map_err(|_| Obstacle::Pieces)?;
        if octets.len() as i64 != piece.taille {
            return Err(Obstacle::Pieces);
        }
        message = message.attachment(piece.media.as_str(), piece.nom.as_str(), octets);
    }
    Ok(message)
}

fn joindre_transfert<'a>(
    b: &'a Brouillon,
    source: &[u8],
    mut message: mail_builder::MessageBuilder<'a>,
) -> Result<mail_builder::MessageBuilder<'a>, Obstacle> {
    let original = MessageParser::default()
        .parse(source)
        .ok_or(Obstacle::Pieces)?;
    for piece in &b.pieces_reprises {
        let partie = original
            .part(piece.partie)
            .filter(|p| p.is_attachment())
            .ok_or(Obstacle::Pieces)?;
        if partie.decoded_len() != piece.taille {
            return Err(Obstacle::Pieces);
        }
        message = message.attachment(
            piece.mime.as_str(),
            piece.nom.as_deref().unwrap_or("piece"),
            partie.decoded().into_owned(),
        );
    }
    Ok(message)
}

/// Lettre signée ou chiffrée : l’entité du navigateur sous les en-têtes du brouillon. Elle
/// porte les pièces déposées ; une pièce reprise d’une lettre n’a pas pu y entrer.
fn sceller(b: &Brouillon, id: &str, entite: &str) -> Result<Vec<u8>, Obstacle> {
    let reprises = !b.pieces_reprises.is_empty()
        || b.origine.as_ref().is_some_and(|o| o.genre == "forward-eml");
    if reprises || b.pieces.iter().any(|p| p.etat != "complete") {
        return Err(Obstacle::Pieces);
    }
    lettre::entetes(b)
        .message_id(id)
        .body(MimePart::raw(entite.as_bytes()))
        .write_to_vec()
        .map_err(|_| Obstacle::Pieces)
}

pub(super) fn composer(
    db: &Database,
    b: &Brouillon,
    (source, pgp): (Option<&[u8]>, Option<&str>),
    id: &str,
    destinataires: Vec<String>,
) -> Result<Lettre, Obstacle> {
    if let Some(entite) = pgp {
        return Ok(Lettre {
            destinataires,
            cci: cci(b),
            mime: sceller(b, id, entite)?,
        });
    }
    let eml = b.origine.as_ref().is_some_and(|o| o.genre == "forward-eml");
    let original = if eml {
        Some(source.ok_or(Obstacle::Pieces)?)
    } else {
        None
    };
    let mut message = lettre::contenu(b, original).message_id(id);
    if !eml && !b.pieces_reprises.is_empty() {
        message = joindre_transfert(b, source.ok_or(Obstacle::Pieces)?, message)?;
    }
    let mime = joindre_fichiers(db, b, message)?
        .write_to_vec()
        .map_err(|_| Obstacle::Pieces)?;
    Ok(Lettre {
        destinataires,
        cci: cci(b),
        mime,
    })
}
