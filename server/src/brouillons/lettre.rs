//! Lettre déposée dans le dossier Brouillons pour un brouillon enregistré.

use mail_builder::{
    MessageBuilder,
    headers::{address::Address, message_id::MessageId, raw::Raw},
    mime::MimePart,
};

use super::stockage::{Brouillon, Contact};
use crate::{Error, identites::Format};

/// En-tête qui désigne, dans la messagerie, les copies d’un même brouillon.
pub(crate) const EN_TETE: &str = "X-Pli-Draft";

// Adresse que l’on peut écrire dans un en-tête sans en changer le sens.
pub(super) fn postale(adresse: &str) -> bool {
    let interdit = |c: char| c.is_whitespace() || c.is_control() || "()<>[]:;@\\,\"".contains(c);
    adresse.split_once('@').is_some_and(|(local, domaine)| {
        let mut labels = domaine.split('.');
        !local.is_empty()
            && !local.contains(interdit)
            && labels.clone().count() > 1
            && labels.all(|label| !label.is_empty() && !label.contains(interdit))
    })
}

// Une adresse à corriger reste dans le brouillon, pas dans la lettre.
pub(super) fn adresses(contacts: &[Contact]) -> Vec<Address<'_>> {
    contacts
        .iter()
        .filter(|contact| postale(&contact.address))
        .map(|contact| Address::new_address(contact.name.as_deref(), contact.address.as_str()))
        .collect()
}

/// En-têtes de la lettre : expéditeur, objet, destinataires visibles et liens de
/// conversation. Une lettre signée ou chiffrée garde les mêmes autour de son entité.
pub(super) fn entetes(brouillon: &Brouillon) -> MessageBuilder<'_> {
    // Le nom affiché est celui que le brouillon a pris avec son identité.
    let nom = Some(brouillon.nom_identite.as_str()).filter(|nom| !nom.is_empty());
    let mut lettre = MessageBuilder::new()
        .from(Address::new_address(nom, brouillon.identite.as_str()))
        .subject(brouillon.objet.as_str());
    let champs = [
        ("To", &brouillon.destinataires.to),
        ("Cc", &brouillon.destinataires.cc),
    ];
    for (champ, contacts) in champs {
        let adresses = adresses(contacts);
        if !adresses.is_empty() {
            lettre = lettre.header(champ, Address::new_list(adresses));
        }
    }
    // Les liens de conversation suivent la lettre jusque dans les autres logiciels.
    if let Some(parent) = &brouillon.en_reponse_a {
        lettre = lettre.in_reply_to(parent.as_str());
    }
    if !brouillon.references.is_empty() {
        let fil = brouillon.references.iter().map(String::as_str);
        lettre = lettre.references(MessageId::new_list(fil));
    }
    lettre
}

pub(super) fn contenu<'a>(
    brouillon: &'a Brouillon,
    original: Option<&'a [u8]>,
) -> MessageBuilder<'a> {
    let mut lettre = entetes(brouillon).text_body(brouillon.texte.as_str());
    // Un brouillon en texte part sans partie HTML.
    if brouillon.format == Format::Html && !brouillon.html.is_empty() {
        lettre = lettre.html_body(brouillon.html.as_str());
    }
    if let Some(octets) = original {
        let piece = MimePart::new("message/rfc822", octets)
            .attachment("message.eml")
            .transfer_encoding("8bit");
        lettre.attachments = Some(vec![piece]);
    }
    lettre
}

pub(super) fn composer(brouillon: &Brouillon, original: Option<&[u8]>) -> Result<Vec<u8>, Error> {
    let domaine = brouillon.identite.rsplit('@').next().unwrap_or_default();
    let mut lettre = contenu(brouillon, original)
        .message_id(format!("{}@{domaine}", brouillon.id))
        .date(brouillon.modifie)
        .header(EN_TETE, Raw::new(brouillon.id.as_str()));
    let cci = adresses(&brouillon.destinataires.bcc);
    if !cci.is_empty() {
        lettre = lettre.bcc(Address::new_list(cci));
    }
    Ok(lettre.write_to_vec()?)
}

#[cfg(test)]
mod tests {
    use mail_parser::MessageParser;

    use super::{super::stockage::Destinataires, *};

    fn contact(address: &str, name: Option<&str>) -> Contact {
        Contact {
            address: address.into(),
            name: name.map(str::to_owned),
        }
    }

    fn brouillon(html: &str) -> Brouillon {
        Brouillon {
            conflit_de: None,
            id: "0190a1b2-0000-7000-8000-0000000000b1".into(),
            version: 3,
            identite: "alice@recette.test".into(),
            nom_identite: String::new(),
            format: Format::Html,
            destinataires: Destinataires {
                to: vec![
                    contact("zoe@exemple.test", Some("Zoé Müller")),
                    contact("zoe@", None),
                ],
                cc: vec![contact("bob@exemple.test", None)],
                bcc: vec![contact("discret@exemple.test", Some("Discret"))],
            },
            objet: "Été à 京都".into(),
            texte: "Bonjour Zoé,\nà bientôt.".into(),
            html: html.into(),
            modifie: 1_764_374_400,
            depot: "en_attente".into(),
            en_reponse_a: None,
            references: Vec::new(),
            origine: None,
            pieces_reprises: Vec::new(),
            pieces: Vec::new(),
        }
    }

    #[test]
    fn n_ecrit_dans_un_en_tete_que_les_adresses_completes() {
        for adresse in [
            "zoe@exemple.test",
            "zoé.müller+pli@exemple.test",
            "z@a.b",
            "zoe@sous.exemple.test",
        ] {
            assert!(postale(adresse), "{adresse}");
        }
        for adresse in [
            "",
            "zoe",
            "@exemple.test",
            "zoe@",
            "zoe@exemple",
            "zoe@exemple.",
            "zoe@.test",
            "zoe@exemple..test",
            "zo e@exemple.test",
            "zo\u{7f}e@exemple.test",
            "zo,e@exemple.test",
            "zoe@exem ple.test",
            "zoe@exemple.te\u{7f}st",
            "zoe@exemple.te<st",
            "zoe@bob@exemple.test",
            "\"zoe\"@exemple.test",
        ] {
            assert!(!postale(adresse), "{adresse}");
        }
    }

    #[test]
    fn compose_une_lettre_relisible_avec_ses_deux_corps() -> Result<(), Error> {
        let source = composer(&brouillon("<p>Bonjour <b>Zoé</b></p>"), None)?;
        let lettre = MessageParser::default().parse(&source).unwrap();
        assert_eq!(lettre.subject(), Some("Été à 京都"));
        assert_eq!(
            lettre.message_id(),
            Some("0190a1b2-0000-7000-8000-0000000000b1@recette.test")
        );
        assert_eq!(lettre.date().unwrap().to_timestamp(), 1_764_374_400);
        assert_eq!(
            lettre.headers().value(EN_TETE).and_then(|v| v.as_text()),
            Some("0190a1b2-0000-7000-8000-0000000000b1")
        );
        let noms = |champ: Option<mail_parser::AddressList<'_>>| -> Vec<(String, String)> {
            champ
                .unwrap()
                .mailboxes()
                .map(|a| {
                    (
                        a.name().unwrap_or_default().to_owned(),
                        a.address().unwrap_or_default().to_owned(),
                    )
                })
                .collect()
        };
        assert_eq!(
            noms(lettre.from()),
            [(String::new(), "alice@recette.test".to_owned())]
        );
        // L’adresse incomplète reste hors de la lettre.
        assert_eq!(
            noms(lettre.to()),
            [("Zoé Müller".to_owned(), "zoe@exemple.test".to_owned())]
        );
        assert_eq!(
            noms(lettre.cc()),
            [(String::new(), "bob@exemple.test".to_owned())]
        );
        assert_eq!(
            noms(lettre.bcc()),
            [("Discret".to_owned(), "discret@exemple.test".to_owned())]
        );
        assert_eq!(
            lettre.body_text(0).as_deref(),
            Some("Bonjour Zoé,\nà bientôt.")
        );
        assert_eq!(
            lettre.body_html(0).as_deref(),
            Some("<p>Bonjour <b>Zoé</b></p>")
        );
        Ok(())
    }

    #[test]
    fn signe_du_nom_affiche_de_l_identite_et_n_ecrit_pas_de_html_en_texte() -> Result<(), Error> {
        let mut signe = brouillon("<p>Bonjour <b>Zoé</b></p>");
        signe.nom_identite = "Alice Müller, atelier".into();
        signe.format = Format::Texte;
        let source = composer(&signe, None)?;
        assert!(!std::str::from_utf8(&source)?.contains("text/html"));
        let lettre = MessageParser::default().parse(&source).unwrap();
        let expediteur = lettre.from().unwrap().first().unwrap();
        assert_eq!(
            (expediteur.name(), expediteur.address()),
            (Some("Alice Müller, atelier"), Some("alice@recette.test"))
        );
        assert_eq!(
            lettre.body_text(0).as_deref(),
            Some("Bonjour Zoé,\nà bientôt.")
        );
        Ok(())
    }

    #[test]
    fn le_transfert_contient_une_lettre_jointe_relisible() -> Result<(), Error> {
        let original = b"From: alice@recette.test\r\nSubject: Premier\r\n\r\nUn message.\r\n";
        let source = composer(&brouillon(""), Some(original))?;
        let lettre = MessageParser::default().parse(&source).unwrap();
        let piece = lettre
            .root()
            .parts()
            .find(|p| p.attachment_name() == Some("message.eml"))
            .unwrap();
        assert_eq!(piece.content_type().unwrap().subtype(), Some("rfc822"));
        assert_eq!(piece.decoded().as_ref(), original);
        assert_eq!(piece.nested().unwrap().subject(), Some("Premier"));
        Ok(())
    }

    #[test]
    fn sans_mise_en_forme_ni_destinataire_la_lettre_n_a_que_son_texte() -> Result<(), Error> {
        let mut seul = brouillon("");
        seul.destinataires = Destinataires::default();
        let source = composer(&seul, None)?;
        assert!(!std::str::from_utf8(&source)?.contains("text/html"));
        let lettre = MessageParser::default().parse(&source).unwrap();
        assert!(lettre.to().is_none() && lettre.cc().is_none() && lettre.bcc().is_none());
        assert_eq!(
            lettre.body_text(0).as_deref(),
            Some("Bonjour Zoé,\nà bientôt.")
        );
        Ok(())
    }
}
