//! Nom d’une pièce tel que la structure MIME (BODYSTRUCTURE) le donne : le paramètre
//! `filename` de sa disposition, sinon le paramètre `name` de son type. `mail-parser`
//! décode les valeurs encodées (RFC 2047, RFC 2231 et ses suites) dans un en-tête de
//! disposition reconstitué à partir de ces paramètres.

use std::borrow::Cow;

use async_imap::imap_proto::BodyStructure;
use mail_parser::MessageParser;

type Parametres<'a> = [(Cow<'a, str>, Cow<'a, str>)];

pub(super) fn nom(partie: &BodyStructure<'_>) -> Option<String> {
    let commun = match partie {
        BodyStructure::Basic { common, .. }
        | BodyStructure::Text { common, .. }
        | BodyStructure::Message { common, .. }
        | BodyStructure::Multipart { common, .. } => common,
    };
    let disposition = commun
        .disposition
        .as_ref()
        .and_then(|d| d.params.as_deref());
    decoder(disposition.unwrap_or_default(), "filename")
        .or_else(|| decoder(commun.ty.params.as_deref().unwrap_or_default(), "name"))
}

// Les paramètres `cle`, `cle*` et leurs suites `cle*0`, `cle*1*`… deviennent ceux d’un
// en-tête `filename`. Une valeur étendue (`*` final) reste brute, les autres sont citées :
// `mail-parser` ne lit pas d’échappement dans une valeur citée, qui perd donc ses guillemets.
fn decoder(parametres: &Parametres<'_>, cle: &str) -> Option<String> {
    let mut entete = String::from("Content-Disposition: attachment");
    for (nom, valeur) in parametres {
        let nom = nom.to_ascii_lowercase();
        let Some(suite) = nom.strip_prefix(cle) else {
            continue;
        };
        let valeur = valeur.replace(['\r', '\n'], "");
        if suite.is_empty() {
            let citee = valeur.replace('"', "");
            entete.push_str(&format!("; filename=\"{citee}\""));
        } else if suite.starts_with('*') {
            entete.push_str(&format!("; filename{suite}={valeur}"));
        }
    }
    entete.push_str("\r\n\r\n");
    let message = MessageParser::default().parse_headers(entete.as_bytes())?;
    let nom = message.content_disposition()?.attribute("filename")?.trim();
    (!nom.is_empty()).then(|| nom.to_owned())
}

#[cfg(test)]
mod tests {
    use async_imap::imap_proto::{AttributeValue, Response};

    use super::nom;

    fn nom_de(partie: &str) -> Option<String> {
        let raw = format!("* 1 FETCH (BODYSTRUCTURE {partie})\r\n");
        let (_, Response::Fetch(_, attrs)) = Response::parse(raw.as_bytes()).unwrap() else {
            panic!("FETCH attendu")
        };
        let AttributeValue::BodyStructure(partie) = &attrs[0] else {
            panic!("BODYSTRUCTURE attendue")
        };
        nom(partie)
    }

    fn piece(type_: &str, disposition: &str) -> String {
        format!(r#"("application" "pdf" {type_} NIL NIL "base64" 2000 NIL {disposition})"#)
    }

    #[test]
    fn prefere_le_nom_de_la_disposition_puis_celui_du_type() {
        let deux = piece(
            r#"("name" "type.pdf")"#,
            r#"("attachment" ("filename" "devis.pdf"))"#,
        );
        assert_eq!(nom_de(&deux).as_deref(), Some("devis.pdf"));
        let type_seul = piece(r#"("NAME" "plan.pdf")"#, r#"("attachment" NIL)"#);
        assert_eq!(nom_de(&type_seul).as_deref(), Some("plan.pdf"));
        let message = r#"("message" "rfc822" ("name" "transfert.eml") NIL NIL "7bit" 30 (NIL "Objet" NIL NIL NIL NIL NIL NIL NIL NIL) ("text" "plain" NIL NIL NIL "7bit" 4 1) 2)"#;
        assert_eq!(nom_de(message).as_deref(), Some("transfert.eml"));
        let texte = r#"("text" "plain" ("charset" "utf-8" "name" "note.txt") NIL NIL "7bit" 4 1)"#;
        assert_eq!(nom_de(texte).as_deref(), Some("note.txt"));
    }

    #[test]
    fn decode_les_noms_encodes_et_leurs_suites() {
        for (disposition, attendu) in [
            (
                r#"("attachment" ("filename" "=?UTF-8?Q?Devis_sign=C3=A9.pdf?="))"#,
                "Devis signé.pdf",
            ),
            (
                r#"("attachment" ("filename*" "UTF-8''%C3%A9t%C3%A9.pdf"))"#,
                "été.pdf",
            ),
            (
                r#"("attachment" ("filename*0*" "UTF-8''rapport%20" "filename*1" "annuel.pdf"))"#,
                "rapport annuel.pdf",
            ),
            (
                r#"("attachment" ("filename" "mot \"cité\" \\ fin.pdf"))"#,
                r#"mot cité \ fin.pdf"#,
            ),
        ] {
            assert_eq!(nom_de(&piece("NIL", disposition)).as_deref(), Some(attendu));
        }
    }

    #[test]
    fn une_piece_sans_nom_n_en_rend_aucun() {
        for (type_, disposition) in [
            ("NIL", "NIL"),
            ("NIL", r#"("attachment" NIL)"#),
            (
                r#"("names" "pas-un-nom.pdf")"#,
                r#"("attachment" ("filenames" "non"))"#,
            ),
            (r#"("name" "  ")"#, r#"("inline" ("filename" " "))"#),
        ] {
            assert_eq!(
                nom_de(&piece(type_, disposition)),
                None,
                "{type_} {disposition}"
            );
        }
    }
}
