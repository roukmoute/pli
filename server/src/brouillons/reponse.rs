//! Brouillon prérempli pour répondre à une lettre ou pour la transférer.

use mail_parser::{AddressList, DateTime, Message, MessageParser, TextList};
use serde::{Deserialize, Serialize};

use super::stockage::{Contact, Destinataires};
use crate::{
    Error,
    identites::{Format, Signature},
    lecture::{assainir_redaction, type_de_partie},
};

#[derive(Clone, Copy, PartialEq)]
pub(crate) enum Genre {
    Reponse,
    ReponseATous,
    Transfert,
    Original,
}

impl Genre {
    /// Lit la fin de la route : `reply`, `reply-all` ou `forward`.
    pub fn lire(action: &str) -> Option<Self> {
        match action {
            "reply" => Some(Self::Reponse),
            "reply-all" => Some(Self::ReponseATous),
            "forward" => Some(Self::Transfert),
            "forward-eml" => Some(Self::Original),
            _ => None,
        }
    }
}

/// Pièce de la lettre d’origine, reprise par référence dans un transfert.
#[derive(Debug, Deserialize, PartialEq, Serialize)]
pub(crate) struct Piece {
    pub partie: u32,
    pub nom: Option<String>,
    pub mime: String,
    pub taille: usize,
}

/// Contenu et liens de conversation du brouillon à créer.
pub(crate) struct Prepare {
    pub destinataires: Destinataires,
    pub objet: String,
    pub texte: String,
    pub html: String,
    pub en_reponse_a: Option<String>,
    pub references: Vec<String>,
    pub pieces: Vec<Piece>,
}

const MOIS: [&str; 12] = [
    "janvier",
    "février",
    "mars",
    "avril",
    "mai",
    "juin",
    "juillet",
    "août",
    "septembre",
    "octobre",
    "novembre",
    "décembre",
];
const TRANSFERE: &str = "---------- Message transféré ----------";

fn contacts(liste: Option<AddressList<'_>>) -> Vec<Contact> {
    let Some(liste) = liste else {
        return Vec::new();
    };
    liste
        .mailboxes()
        .filter_map(|boite| {
            Some(Contact {
                address: boite.address()?.to_owned(),
                name: boite.name().map(str::to_owned),
            })
        })
        .collect()
}

fn identifiants(liste: Option<TextList<'_>>) -> Vec<String> {
    let Some(liste) = liste else {
        return Vec::new();
    };
    liste.iter().map(str::to_owned).collect()
}

// Ajoute les contacts que la réponse n’a pas encore. Les adresses de la boîte sont déjà vues.
fn ajouter(liste: &mut Vec<Contact>, vues: &mut Vec<String>, contacts: Vec<Contact>) {
    for contact in contacts {
        let adresse = contact.address.to_lowercase();
        if !vues.contains(&adresse) {
            vues.push(adresse);
            liste.push(contact);
        }
    }
}

// Une réponse s’adresse à Reply-To, sinon à l’expéditeur. La réponse à tous reprend
// aussi À et Cc. Les Cci d’un envoi précédent ne sont jamais repris.
fn destinataires(genre: Genre, lettre: &Message<'_>, propres: &[String]) -> Destinataires {
    let mut destinataires = Destinataires::default();
    let mut vues: Vec<String> = propres.iter().map(|p| p.to_lowercase()).collect();
    let reponse = contacts(lettre.reply_to());
    let cible = if reponse.is_empty() {
        contacts(lettre.from())
    } else {
        reponse
    };
    ajouter(&mut destinataires.to, &mut vues, cible);
    if genre == Genre::ReponseATous {
        ajouter(&mut destinataires.to, &mut vues, contacts(lettre.to()));
        ajouter(&mut destinataires.cc, &mut vues, contacts(lettre.cc()));
    }
    destinataires
}

// Ajoute le préfixe à l’objet, sauf s’il en porte déjà un de la même famille.
fn prefixer(objet: &str, ajout: &str, famille: &[&str]) -> String {
    let objet = objet.trim();
    let debut = objet.to_lowercase();
    let porte = famille.iter().any(|prefixe| {
        debut
            .strip_prefix(prefixe)
            .is_some_and(|suite| suite.trim_start().starts_with(':'))
    });
    if porte {
        objet.to_owned()
    } else {
        format!("{ajout} {objet}").trim_end().to_owned()
    }
}

// Texte placé dans le HTML du brouillon, hors de toute balise.
fn echapper(texte: &str) -> String {
    texte
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn ecrire(contact: &Contact) -> String {
    match &contact.name {
        Some(nom) => format!("{nom} <{}>", contact.address),
        None => contact.address.clone(),
    }
}

fn liste(contacts: &[Contact]) -> String {
    contacts.iter().map(ecrire).collect::<Vec<_>>().join(", ")
}

// Date telle que l’expéditeur l’a écrite, dans son fuseau.
fn date(date: &DateTime) -> String {
    let mois = MOIS
        .get(usize::from(date.month).wrapping_sub(1))
        .copied()
        .unwrap_or_default();
    format!(
        "{} {mois} {} à {:02}:{:02}",
        date.day, date.year, date.hour, date.minute
    )
}

// Chaque ligne du texte d’origine, précédée du signe de citation.
fn citer(texte: &str) -> String {
    texte
        .lines()
        .map(|ligne| format!("> {ligne}").trim_end().to_owned())
        .collect::<Vec<_>>()
        .join("\n")
}

fn pieces(lettre: &Message<'_>) -> Vec<Piece> {
    lettre
        .root()
        .parts()
        .filter(|partie| partie.is_attachment())
        .map(|partie| Piece {
            partie: partie.id(),
            nom: partie.attachment_name().map(str::to_owned),
            mime: type_de_partie(partie),
            taille: partie.decoded_len(),
        })
        .collect()
}

/// Ce que la boîte apporte au brouillon préparé.
pub(crate) struct Boite<'a> {
    /// Adresses des identités de la boîte : une réponse ne leur est jamais adressée.
    pub propres: &'a [String],
    /// Signature de l’identité qui écrit, placée sous la zone de saisie.
    pub signature: &'a Signature,
    /// En texte, le brouillon n’a pas de corps HTML.
    pub format: Format,
}

impl Boite<'_> {
    // Le HTML du brouillon : vide en texte.
    fn html(&self, html: String) -> String {
        match self.format {
            Format::Html => html,
            Format::Texte => String::new(),
        }
    }
}

/// Prépare le brouillon à partir de la lettre d’origine, pour la boîte qui l’écrit.
/// Le contenu cité passe par l’assainissement des brouillons : ni script ni image.
pub(crate) fn preparer(genre: Genre, source: &[u8], boite: &Boite<'_>) -> Result<Prepare, Error> {
    let lettre = MessageParser::default()
        .parse(source)
        .ok_or("Message MIME illisible.")?;
    let signature = (boite.signature.bloc_texte(), boite.signature.bloc_html());
    if genre == Genre::Original {
        let html = if signature.1.is_empty() {
            String::new()
        } else {
            format!("<p><br></p>{}", signature.1)
        };
        return Ok(Prepare {
            destinataires: Destinataires::default(),
            objet: prefixer(
                lettre.subject().unwrap_or_default(),
                "Fwd:",
                &["fwd", "fw", "tr"],
            ),
            texte: signature.0,
            html: boite.html(html),
            en_reponse_a: None,
            references: Vec::new(),
            pieces: vec![Piece {
                partie: 0,
                nom: Some("message.eml".into()),
                mime: "message/rfc822".into(),
                taille: source.len(),
            }],
        });
    }
    let auteur = liste(&contacts(lettre.from()));
    let ecrite = lettre.date().map(|d| date(&d)).unwrap_or_default();
    let objet = lettre.subject().unwrap_or_default();
    let corps = assainir_redaction(&lettre.html_bodies().collect::<Vec<_>>().join("\n"));
    let texte = lettre.body_text(0).unwrap_or_default();
    if genre == Genre::Transfert {
        let entete: Vec<String> = [
            ("De", auteur),
            ("Date", ecrite),
            ("Objet", objet.to_owned()),
            ("À", liste(&contacts(lettre.to()))),
            ("Cc", liste(&contacts(lettre.cc()))),
        ]
        .into_iter()
        .filter(|(_, valeur)| !valeur.is_empty())
        .map(|(nom, valeur)| format!("{nom} : {valeur}"))
        .collect();
        let lignes: Vec<String> = entete.iter().map(|ligne| echapper(ligne)).collect();
        return Ok(Prepare {
            destinataires: Destinataires::default(),
            objet: prefixer(objet, "Fwd:", &["fwd", "fw", "tr"]),
            texte: format!(
                "{}\n\n{TRANSFERE}\n{}\n\n{texte}",
                signature.0,
                entete.join("\n")
            ),
            html: boite.html(format!(
                "<p><br></p>{}<p>{TRANSFERE}<br>{}</p>{corps}",
                signature.1,
                lignes.join("<br>")
            )),
            en_reponse_a: None,
            references: Vec::new(),
            pieces: pieces(&lettre),
        });
    }
    let quand = if ecrite.is_empty() {
        String::new()
    } else {
        format!("Le {ecrite}, ")
    };
    let annonce = format!("{quand}{auteur} a écrit :");
    let en_reponse_a = lettre.message_id().map(str::to_owned);
    // Sans References, le lien de la lettre d’origine est dans son In-Reply-To.
    let mut references = identifiants(lettre.references());
    if references.is_empty() {
        references = identifiants(lettre.in_reply_to());
    }
    references.extend(en_reponse_a.clone());
    Ok(Prepare {
        destinataires: destinataires(genre, &lettre, boite.propres),
        objet: prefixer(objet, "Re:", &["re"]),
        texte: format!("{}\n\n{annonce}\n{}", signature.0, citer(&texte)),
        html: boite.html(format!(
            "<p><br></p>{}<p>{}</p><blockquote>{corps}</blockquote>",
            signature.1,
            echapper(&annonce)
        )),
        en_reponse_a,
        references,
        pieces: Vec::new(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALICE: &str = "alice@recette.test";
    const PIEGE: &str = concat!(
        "<p>Rendez-vous <b>samedi</b></p><script>alert(1)</script>",
        "<img src=\"https://images.recette.test/suivi.png\">",
        "<a href=\"javascript:alert(2)\">piège</a>"
    );

    fn lettre(entetes: &str, corps: &str) -> String {
        format!(
            concat!(
                "{}MIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=x\r\n\r\n",
                "--x\r\nContent-Type: text/html; charset=utf-8\r\n\r\n{}\r\n",
                "--x\r\nContent-Type: application/pdf\r\n",
                "Content-Disposition: attachment; filename=plan.pdf\r\n",
                "Content-Transfer-Encoding: base64\r\n\r\nUERG\r\n--x--\r\n"
            ),
            entetes, corps
        )
    }

    fn jardin() -> String {
        lettre(
            concat!(
                "From: Noa Martin <noa@recette.test>\r\n",
                "Reply-To: \"Atelier, Réponses\" <reponses@recette.test>\r\n",
                "To: Alice <ALICE@recette.test>, =?UTF-8?Q?Zo=C3=A9_M=C3=BCller?= <zoe@exemple.test>\r\n",
                "Cc: bob@exemple.test, zoe@exemple.test, Noa <noa@recette.test>\r\n",
                "Bcc: discret@exemple.test\r\n",
                "Subject: Le jardin\r\n",
                "Date: Sat, 28 Nov 2026 10:04:00 +0100\r\n",
                "Message-ID: <jardin-2@recette.test>\r\n",
                "In-Reply-To: <jardin-1@recette.test>\r\n",
                "References: <jardin-0@recette.test> <jardin-1@recette.test>\r\n",
            ),
            PIEGE,
        )
    }

    fn pour(
        genre: Genre,
        source: &[u8],
        propres: &[&str],
        signature: &Signature,
        format: Format,
    ) -> Result<Prepare, Error> {
        let propres: Vec<String> = propres.iter().map(|p| (*p).to_owned()).collect();
        let boite = Boite {
            propres: &propres,
            signature,
            format,
        };
        preparer(genre, source, &boite)
    }

    // Une boîte d’une seule identité, sans signature, en HTML.
    fn alice(genre: Genre, source: &[u8]) -> Result<Prepare, Error> {
        pour(genre, source, &[ALICE], &Signature::default(), Format::Html)
    }

    fn signee() -> Signature {
        Signature {
            texte: "Alice Martin\nRecette".into(),
            html: "<p>Alice <b>Martin</b></p>".into(),
        }
    }

    fn adresses(contacts: &[Contact]) -> Vec<(&str, Option<&str>)> {
        contacts
            .iter()
            .map(|c| (c.address.as_str(), c.name.as_deref()))
            .collect()
    }

    #[test]
    fn repond_a_l_adresse_de_reponse_et_garde_le_lien_de_conversation() -> Result<(), Error> {
        let reponse = alice(Genre::Reponse, jardin().as_bytes())?;
        assert_eq!(
            adresses(&reponse.destinataires.to),
            [("reponses@recette.test", Some("Atelier, Réponses"))]
        );
        assert!(reponse.destinataires.cc.is_empty() && reponse.destinataires.bcc.is_empty());
        assert_eq!(reponse.objet, "Re: Le jardin");
        assert_eq!(
            reponse.en_reponse_a.as_deref(),
            Some("jardin-2@recette.test")
        );
        assert_eq!(
            reponse.references,
            [
                "jardin-0@recette.test",
                "jardin-1@recette.test",
                "jardin-2@recette.test"
            ]
        );
        // La citation ne réintroduit ni script, ni image distante, ni lien actif.
        assert_eq!(
            reponse.html,
            concat!(
                "<p><br></p><p>Le 28 novembre 2026 à 10:04, ",
                "Noa Martin &lt;noa@recette.test&gt; a écrit :</p>",
                "<blockquote><p>Rendez-vous <b>samedi</b></p>",
                "<a rel=\"noopener noreferrer\">piège</a></blockquote>"
            )
        );
        assert_eq!(
            reponse.texte,
            "\n\nLe 28 novembre 2026 à 10:04, Noa Martin <noa@recette.test> a écrit :\n> Rendez-vous samedi\n> piège"
        );
        assert!(reponse.pieces.is_empty());
        Ok(())
    }

    #[test]
    fn repond_a_tous_sans_le_compte_ni_doublon_ni_copie_cachee() -> Result<(), Error> {
        let reponse = alice(Genre::ReponseATous, jardin().as_bytes())?;
        assert_eq!(
            adresses(&reponse.destinataires.to),
            [
                ("reponses@recette.test", Some("Atelier, Réponses")),
                ("zoe@exemple.test", Some("Zoé Müller"))
            ]
        );
        assert_eq!(
            adresses(&reponse.destinataires.cc),
            [
                ("bob@exemple.test", None),
                ("noa@recette.test", Some("Noa"))
            ]
        );
        assert!(reponse.destinataires.bcc.is_empty());
        assert_eq!(reponse.references.len(), 3);
        Ok(())
    }

    #[test]
    fn repond_a_tous_sans_aucune_identite_de_la_boite() -> Result<(), Error> {
        let identites = [ALICE, "BOB@exemple.test"];
        let reponse = pour(
            Genre::ReponseATous,
            jardin().as_bytes(),
            &identites,
            &Signature::default(),
            Format::Html,
        )?;
        assert_eq!(
            adresses(&reponse.destinataires.to),
            [
                ("reponses@recette.test", Some("Atelier, Réponses")),
                ("zoe@exemple.test", Some("Zoé Müller"))
            ]
        );
        assert_eq!(
            adresses(&reponse.destinataires.cc),
            [("noa@recette.test", Some("Noa"))]
        );
        Ok(())
    }

    #[test]
    fn signe_sous_la_zone_de_saisie_avant_la_citation_ou_le_transfert() -> Result<(), Error> {
        let signee = signee();
        let reponse = pour(
            Genre::Reponse,
            jardin().as_bytes(),
            &[ALICE],
            &signee,
            Format::Html,
        )?;
        assert_eq!(
            reponse.texte,
            concat!(
                "\n\n-- \nAlice Martin\nRecette\n\nLe 28 novembre 2026 à 10:04, ",
                "Noa Martin <noa@recette.test> a écrit :\n> Rendez-vous samedi\n> piège"
            )
        );
        assert!(
            reponse.html.starts_with(concat!(
                "<p><br></p><div>-- <br><p>Alice <b>Martin</b></p></div>",
                "<p>Le 28 novembre 2026 à 10:04, "
            )),
            "{}",
            reponse.html
        );
        let transfert = pour(
            Genre::Transfert,
            jardin().as_bytes(),
            &[ALICE],
            &signee,
            Format::Html,
        )?;
        assert!(
            transfert
                .texte
                .starts_with(&format!("\n\n-- \nAlice Martin\nRecette\n\n{TRANSFERE}\n")),
            "{}",
            transfert.texte
        );
        assert!(
            transfert.html.starts_with(&format!(
                "<p><br></p><div>-- <br><p>Alice <b>Martin</b></p></div><p>{TRANSFERE}<br>"
            )),
            "{}",
            transfert.html
        );
        let original = pour(
            Genre::Original,
            jardin().as_bytes(),
            &[ALICE],
            &signee,
            Format::Html,
        )?;
        assert_eq!(original.texte, "\n\n-- \nAlice Martin\nRecette");
        assert_eq!(
            original.html,
            "<p><br></p><div>-- <br><p>Alice <b>Martin</b></p></div>"
        );
        // Sans signature, le transfert en pièce jointe reste vide.
        let nu = alice(Genre::Original, jardin().as_bytes())?;
        assert_eq!((nu.texte.as_str(), nu.html.as_str()), ("", ""));
        // Une signature seulement mise en forme le signe en HTML, et non en texte.
        let initiales = Signature {
            texte: String::new(),
            html: "<p><b>AM</b></p>".into(),
        };
        let mis_en_forme = pour(
            Genre::Original,
            jardin().as_bytes(),
            &[ALICE],
            &initiales,
            Format::Html,
        )?;
        assert_eq!(
            (mis_en_forme.texte.as_str(), mis_en_forme.html.as_str()),
            ("", "<p><br></p><div>-- <br><p><b>AM</b></p></div>")
        );
        Ok(())
    }

    #[test]
    fn en_texte_le_brouillon_prepare_n_a_pas_de_html() -> Result<(), Error> {
        for genre in [
            Genre::Reponse,
            Genre::ReponseATous,
            Genre::Transfert,
            Genre::Original,
        ] {
            let prepare = pour(
                genre,
                jardin().as_bytes(),
                &[ALICE],
                &signee(),
                Format::Texte,
            )?;
            assert_eq!(prepare.html, "");
            assert!(prepare.texte.starts_with("\n\n-- \nAlice Martin\nRecette"));
        }
        Ok(())
    }

    #[test]
    fn sans_adresse_de_reponse_s_adresse_a_l_expediteur_sans_repeter_le_prefixe()
    -> Result<(), Error> {
        let source = lettre(
            concat!(
                "From: noa@recette.test\r\nTo: alice@recette.test\r\n",
                "Subject:  RE : Le jardin \r\nMessage-ID: <jardin-3@recette.test>\r\n",
                "In-Reply-To: <jardin-2@recette.test>\r\n",
            ),
            "<p>Entendu &amp; noté</p>",
        );
        for genre in [Genre::Reponse, Genre::ReponseATous] {
            let reponse = alice(genre, source.as_bytes())?;
            assert_eq!(
                adresses(&reponse.destinataires.to),
                [("noa@recette.test", None)]
            );
            assert!(reponse.destinataires.cc.is_empty());
            assert_eq!(reponse.objet, "RE : Le jardin");
            // Sans References, le lien passe par In-Reply-To. Sans date, l’annonce s’en passe.
            assert_eq!(
                reponse.references,
                ["jardin-2@recette.test", "jardin-3@recette.test"]
            );
            assert_eq!(
                reponse.html,
                concat!(
                    "<p><br></p><p>noa@recette.test a écrit :</p>",
                    "<blockquote><p>Entendu &amp; noté</p></blockquote>"
                )
            );
        }
        // Un objet qui commence comme le préfixe sans en être un le reçoit.
        for (objet, attendu) in [
            ("Rendez-vous : samedi", "Re: Rendez-vous : samedi"),
            ("Réponse", "Re: Réponse"),
            ("re:plan", "re:plan"),
            ("", "Re:"),
        ] {
            assert_eq!(prefixer(objet, "Re:", &["re"]), attendu, "{objet}");
        }
        Ok(())
    }

    #[test]
    fn transfere_le_contenu_assaini_et_reprend_les_pieces_par_reference() -> Result<(), Error> {
        let transfert = alice(Genre::Transfert, jardin().as_bytes())?;
        assert_eq!(transfert.destinataires, Destinataires::default());
        assert_eq!(transfert.objet, "Fwd: Le jardin");
        assert_eq!(transfert.en_reponse_a, None);
        assert!(transfert.references.is_empty());
        assert_eq!(
            transfert.html,
            concat!(
                "<p><br></p><p>---------- Message transféré ----------",
                "<br>De : Noa Martin &lt;noa@recette.test&gt;",
                "<br>Date : 28 novembre 2026 à 10:04",
                "<br>Objet : Le jardin",
                "<br>À : Alice &lt;ALICE@recette.test&gt;, Zoé Müller &lt;zoe@exemple.test&gt;",
                "<br>Cc : bob@exemple.test, zoe@exemple.test, Noa &lt;noa@recette.test&gt;</p>",
                "<p>Rendez-vous <b>samedi</b></p><a rel=\"noopener noreferrer\">piège</a>"
            )
        );
        assert!(transfert.texte.starts_with(
            "\n\n---------- Message transféré ----------\nDe : Noa Martin <noa@recette.test>\nDate : 28 novembre 2026 à 10:04\n"
        ));
        assert!(transfert.texte.ends_with("\n\nRendez-vous samedi\npiège"));
        assert_eq!(transfert.pieces.len(), 1);
        let piece = &transfert.pieces[0];
        assert_eq!(
            (piece.nom.as_deref(), piece.mime.as_str(), piece.taille),
            (Some("plan.pdf"), "application/pdf", 3)
        );
        // Un transfert déjà préfixé ne l’est pas deux fois, quelle que soit la famille.
        for objet in ["Fwd: Plan", "FW: Plan", "TR : Plan", "tr: Plan"] {
            assert_eq!(prefixer(objet, "Fwd:", &["fwd", "fw", "tr"]), objet);
        }
        assert_eq!(
            prefixer("Travaux", "Fwd:", &["fwd", "fw", "tr"]),
            "Fwd: Travaux"
        );
        Ok(())
    }

    #[test]
    fn ecrit_chaque_mois_et_refuse_une_source_illisible() {
        let ecrite = |mois: u8| {
            date(&DateTime {
                year: 2026,
                month: mois,
                day: 3,
                hour: 7,
                minute: 5,
                second: 0,
                tz_before_gmt: false,
                tz_hour: 0,
                tz_minute: 0,
            })
        };
        assert_eq!(ecrite(1), "3 janvier 2026 à 07:05");
        assert_eq!(ecrite(12), "3 décembre 2026 à 07:05");
        assert_eq!(ecrite(0), "3  2026 à 07:05");
        assert_eq!(ecrite(13), "3  2026 à 07:05");
        assert!(alice(Genre::Reponse, b"").is_err());
        assert!(Genre::lire("reply") == Some(Genre::Reponse));
        assert!(Genre::lire("reply-all") == Some(Genre::ReponseATous));
        assert!(Genre::lire("forward") == Some(Genre::Transfert));
        assert!(Genre::lire("open").is_none());
    }
}
