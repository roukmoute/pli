use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, Mutex},
};

use ammonia::{Builder, Url, UrlRelative};
use mail_parser::{MessageParser, MessagePart};
use percent_encoding::percent_decode_str;
use serde::{Deserialize, Serialize};

use crate::Error;

// Invalider aussi les images lorsqu’une politique de rendu change. Depuis la version 3,
// un rendu verse aussi le texte de la lettre dans l’index de recherche ; depuis la 4, il
// dit si la lettre est signée ou chiffrée en PGP/MIME ; depuis la 5, il garde les styles
// et les dimensions que l’expéditeur a donnés. La 6 conserve aussi hidden pour
// repérer une image dissimulée dans une lettre ou dans un conteneur masqué.
pub(crate) const VERSION: u32 = 6;

/// Texte indexé d’une lettre, en octets : une lettre très longue ne gonfle pas l’index.
const TEXTE_MAX: usize = 100_000;

#[derive(Serialize, Deserialize, Debug, PartialEq, Clone)]
#[serde(tag = "type", rename_all = "lowercase")]
pub(super) enum Image {
    Integree { partie: u32 },
    Distante { url: String },
}

#[derive(Serialize, Deserialize, Clone)]
pub(super) struct Piece {
    pub nom: Option<String>,
    mime: String,
    taille: usize,
    /// Chemin de la partie dans la lettre, tel que `FETCH BODY[…]` le désigne.
    pub partie: String,
    /// Codage de transfert de la partie, selon `mail_parser::Encoding`.
    pub encodage: u8,
    /// Type annoncé au téléchargement : un format actif devient un simple fichier.
    pub servi: String,
}

/// Lettre scellée en PGP/MIME : le navigateur la déchiffre ou en vérifie la signature.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(super) enum Pgp {
    Chiffre,
    Signe,
}

impl Pgp {
    fn de(message: &mail_parser::Message<'_>) -> Option<Self> {
        let genre = message.content_type()?;
        let protocole = genre.attribute("protocol")?.to_ascii_lowercase();
        if !genre.ctype().eq_ignore_ascii_case("multipart") {
            return None;
        }
        match (
            genre.subtype()?.to_ascii_lowercase().as_str(),
            protocole.as_str(),
        ) {
            ("encrypted", "application/pgp-encrypted") => Some(Self::Chiffre),
            ("signed", "application/pgp-signature") => Some(Self::Signe),
            _ => None,
        }
    }
}

#[derive(Serialize, Deserialize, Clone)]
pub(super) struct Contenu {
    pub html: String,
    pub images: Vec<Image>,
    pub pieces: Vec<Piece>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pgp: Option<Pgp>,
}

pub(super) struct ImageMime {
    pub partie: u32,
    pub mime: String,
    pub octets: Vec<u8>,
}

pub(crate) fn mime(part: MessagePart<'_>) -> String {
    part.content_type()
        .and_then(|t| Some(format!("{}/{}", t.ctype(), t.subtype()?).to_ascii_lowercase()))
        .unwrap_or_else(|| "application/octet-stream".into())
}

fn raster(mime: &str) -> bool {
    matches!(
        mime,
        "image/jpeg" | "image/png" | "image/gif" | "image/webp"
    )
}

// Seuls les formats affichés sans contenu actif gardent leur type. Le texte garde
// son jeu de caractères quand celui-ci est connu.
fn servi(mime: &str, jeu: Option<&str>) -> String {
    let jeu = jeu.map(str::to_ascii_lowercase);
    match (mime, jeu.as_deref()) {
        (
            "text/plain",
            Some(jeu @ ("utf-8" | "us-ascii" | "iso-8859-1" | "iso-8859-15" | "windows-1252")),
        ) => format!("text/plain; charset={jeu}"),
        ("text/plain" | "application/pdf", _) => mime.into(),
        _ if raster(mime) => mime.into(),
        _ => "application/octet-stream".into(),
    }
}

// Chemin IMAP de la partie : son rang dans chaque multipart qui l’englobe. Le
// corps d’une lettre sans multipart est la partie 1.
fn section(part: MessagePart<'_>) -> String {
    let mut rangs = Vec::new();
    let mut courante = part;
    while let Some(parent) = courante.parent() {
        let id = courante.id();
        rangs.push(parent.children().take_while(|e| e.id() != id).count() + 1);
        courante = parent;
    }
    if rangs.is_empty() {
        return "1".into();
    }
    rangs
        .iter()
        .rev()
        .map(usize::to_string)
        .collect::<Vec<_>>()
        .join(".")
}

fn reference(value: &str, parties: &HashMap<String, u32>) -> Option<Image> {
    let url = Url::parse(value.trim()).ok()?;
    match url.scheme() {
        "cid" => {
            let id = percent_decode_str(url.path()).decode_utf8().ok()?;
            Some(Image::Integree {
                partie: *parties.get(id.as_ref())?,
            })
        }
        "http" | "https" => Some(Image::Distante { url: url.into() }),
        _ => None,
    }
}

// Mise en forme admise dans une lettre lue comme dans une lettre écrite.
fn politique<'a>() -> Builder<'a> {
    let mut politique = Builder::default();
    politique
        .tags(
            [
                "p",
                "div",
                "span",
                "br",
                "hr",
                "a",
                "img",
                "strong",
                "b",
                "em",
                "i",
                "u",
                "s",
                "small",
                "sub",
                "sup",
                "blockquote",
                "pre",
                "code",
                "h1",
                "h2",
                "h3",
                "h4",
                "h5",
                "h6",
                "ul",
                "ol",
                "li",
                "dl",
                "dt",
                "dd",
                "table",
                "thead",
                "tbody",
                "tfoot",
                "tr",
                "th",
                "td",
                "caption",
                "figure",
                "figcaption",
            ]
            .into_iter()
            .collect(),
        )
        .add_clean_content_tags(["form", "iframe", "object", "template", "svg", "math"])
        .generic_attributes(HashSet::from(["lang", "dir", "title"]))
        .tag_attributes(HashMap::from([
            ("a", HashSet::from(["href"])),
            ("img", HashSet::from(["src", "alt"])),
            ("td", HashSet::from(["colspan", "rowspan"])),
            ("th", HashSet::from(["colspan", "rowspan"])),
        ]))
        .url_schemes(HashSet::from(["http", "https", "mailto", "cid"]))
        .url_relative(UrlRelative::Deny);
    politique
}

// Mise en forme d’une lettre lue : celle de la rédaction, plus les feuilles de style, les
// attributs `style` et `class` et les dimensions que l’expéditeur a donnés. La lettre
// s’affiche dans un cadre isolé, sans script, dont la politique de sécurité bloque toute
// ressource que le lecteur n’a pas autorisée : ses styles ne chargent rien et ne touchent
// rien hors du cadre. Le titre d’un document complet ne devient pas du texte.
fn politique_lecture<'a>() -> Builder<'a> {
    let mut politique = politique();
    politique
        .add_tags([
            "style", "center", "font", "col", "colgroup", "section", "article", "header", "footer",
            "main", "address", "abbr", "mark", "del", "ins", "q", "cite",
        ])
        .rm_clean_content_tags(["style"])
        .add_clean_content_tags(["title"])
        .add_generic_attributes(["style", "class", "id", "align", "role", "hidden"])
        .add_tag_attributes("img", ["width", "height"])
        .add_tag_attributes(
            "table",
            [
                "width",
                "height",
                "border",
                "cellpadding",
                "cellspacing",
                "bgcolor",
            ],
        )
        .add_tag_attributes("tr", ["valign", "bgcolor"])
        .add_tag_attributes("td", ["width", "height", "valign", "bgcolor", "nowrap"])
        .add_tag_attributes("th", ["width", "height", "valign", "bgcolor", "nowrap"])
        .add_tag_attributes("col", ["width", "span"])
        .add_tag_attributes("colgroup", ["width", "span"])
        .add_tag_attributes("font", ["color", "face", "size"]);
    politique
}

fn assainir(source: &str, parties: HashMap<String, u32>) -> (String, Vec<Image>) {
    let images = Arc::new(Mutex::new(Vec::new()));
    let capture = images.clone();
    let html = politique_lecture()
        .attribute_filter(move |tag, attr, value| {
            if (tag, attr) != ("img", "src") {
                return Some(value.into());
            }
            let image = reference(value, &parties)?;
            let mut list = capture.lock().ok()?;
            let index = list.len();
            list.push(image);
            // Un identifiant opaque ne peut déclencher aucune requête HTTP.
            Some(format!("cid:pli-{index}").into())
        })
        .clean(source)
        .to_string();
    let images = std::mem::take(&mut *images.lock().expect("analyse HTML terminée"));
    (html, images)
}

/// Assainit le corps d’un brouillon. Une lettre écrite ne porte pas d’image.
pub(crate) fn assainir_redaction(source: &str) -> String {
    politique().rm_tags(["img"]).clean(source).to_string()
}

/// Rendu assaini de la lettre, ses images intégrées et son texte pour l’index.
pub(super) fn analyser(bytes: &[u8]) -> Result<(Contenu, Vec<ImageMime>, String), Error> {
    let message = MessageParser::default()
        .parse(bytes)
        .ok_or("Message MIME illisible.")?;
    let mut identifiants = HashMap::new();
    let mut pieces = Vec::new();
    let mut integrees = Vec::new();
    for part in message.root().parts() {
        let mime = mime(part);
        if part.is_attachment() {
            let jeu = part.content_type().and_then(|t| t.attribute("charset"));
            pieces.push(Piece {
                nom: part.attachment_name().map(str::to_owned),
                servi: servi(&mime, jeu),
                mime: mime.clone(),
                taille: part.decoded_len(),
                partie: section(part),
                encodage: part.encoding().into(),
            });
        }
        if let Some(cid) = part.content_id()
            && raster(&mime)
        {
            identifiants.insert(cid.to_owned(), part.id());
            integrees.push(ImageMime {
                partie: part.id(),
                mime,
                octets: part.decoded().into_owned(),
            });
        }
    }
    let source = message.html_bodies().collect::<Vec<_>>().join("\n");
    let (html, images) = assainir(&source, identifiants);
    let mut texte = message.text_bodies().collect::<Vec<_>>().join("\n");
    texte.truncate(texte.floor_char_boundary(TEXTE_MAX));
    Ok((
        Contenu {
            html,
            images,
            pieces,
            pgp: Pgp::de(&message),
        },
        integrees,
        texte,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn garde_le_masquage_et_les_dimensions_sans_source_active() {
        let (html, images) = assainir(
            r#"<span hidden><img height="1" width="1" src="https://images.test/x"></span>"#,
            HashMap::new(),
        );
        assert!(html.contains("hidden"));
        assert!(html.contains(r#"height="1" width="1" src="cid:pli-0""#));
        assert!(!html.contains("https://"));
        assert_eq!(images.len(), 1);
    }

    #[test]
    fn dit_si_la_lettre_est_signee_ou_chiffree_en_pgp() {
        let scellee = |genre: &str| {
            let lettre = format!(
                "From: bob@recette.test\r\nContent-Type: {genre}; boundary=\"b\"\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\nTexte\r\n--b\r\nContent-Type: application/octet-stream\r\n\r\nxx\r\n--b--\r\n"
            );
            analyser(lettre.as_bytes()).unwrap().0.pgp
        };
        assert_eq!(
            scellee("multipart/encrypted; protocol=\"application/pgp-encrypted\""),
            Some(Pgp::Chiffre)
        );
        assert_eq!(
            scellee("Multipart/Signed; micalg=pgp-sha256; protocol=\"Application/PGP-Signature\""),
            Some(Pgp::Signe)
        );
        // S/MIME, un multipart ordinaire ou un protocole croisé ne sont pas du PGP.
        for autre in [
            "multipart/signed; protocol=\"application/pkcs7-signature\"",
            "multipart/mixed",
            "multipart/encrypted; protocol=\"application/pgp-signature\"",
            "multipart/signed",
        ] {
            assert_eq!(scellee(autre), None, "{autre}");
        }
        let simple = analyser(b"Subject: x\r\n\r\nTexte").unwrap().0;
        assert_eq!(simple.pgp, None);
        // Le rendu en cache ne cite le PGP que pour une lettre scellée.
        assert!(!serde_json::to_string(&simple).unwrap().contains("pgp"));
    }

    #[test]
    fn rend_le_texte_de_la_lettre_pour_l_index() {
        let texte = |lettre: &str| analyser(lettre.as_bytes()).unwrap().2;
        let alternative = concat!(
            "Content-Type: multipart/alternative; boundary=a\r\n\r\n",
            "--a\r\nContent-Type: text/plain\r\n\r\nTondeuse comprise.\r\n",
            "--a\r\nContent-Type: text/html\r\n\r\n<p>Autre version</p>\r\n--a--\r\n"
        );
        assert_eq!(texte(alternative).trim(), "Tondeuse comprise.");
        let html = "Content-Type: text/html\r\n\r\n<p>Bonjour <b>Noa</b></p>";
        assert_eq!(texte(html).trim(), "Bonjour Noa");
        // Une lettre très longue s’arrête au dernier caractère entier avant la limite.
        let entete = "Content-Type: text/plain; charset=utf-8\r\n\r\n";
        let longue = texte(&format!("{entete}a{}", "é".repeat(60_000)));
        assert_eq!(longue.len(), TEXTE_MAX - 1);
        assert!(longue.ends_with('é'));
    }

    fn pieces(lettre: &str) -> Vec<(Option<String>, String, String, u8)> {
        let (contenu, ..) = analyser(lettre.as_bytes()).unwrap();
        contenu
            .pieces
            .into_iter()
            .map(|p| (p.nom, p.partie, p.servi, p.encodage))
            .collect()
    }

    #[test]
    fn numerote_chaque_piece_comme_la_messagerie() {
        let lettre = concat!(
            "Content-Type: multipart/mixed; boundary=a\r\n\r\n",
            "--a\r\nContent-Type: multipart/alternative; boundary=b\r\n\r\n",
            "--b\r\nContent-Type: text/plain\r\n\r\nTexte\r\n",
            "--b\r\nContent-Type: text/html\r\n\r\n<p>Texte</p>\r\n--b--\r\n",
            "--a\r\nContent-Type: application/pdf\r\nContent-Disposition: attachment; filename=plan.pdf\r\n",
            "Content-Transfer-Encoding: base64\r\n\r\nJVBERg==\r\n",
            "--a\r\nContent-Type: multipart/mixed; boundary=c\r\n\r\n",
            "--c\r\nContent-Type: text/plain\r\n\r\nAvant\r\n",
            "--c\r\nContent-Type: image/png\r\nContent-Disposition: attachment; filename=photo.png\r\n",
            "Content-Transfer-Encoding: quoted-printable\r\n\r\n=89PNG\r\n--c--\r\n",
            "--a--\r\n"
        );
        assert_eq!(
            pieces(lettre),
            [
                (
                    Some("plan.pdf".into()),
                    "2".into(),
                    "application/pdf".into(),
                    2
                ),
                (
                    Some("photo.png".into()),
                    "3.2".into(),
                    "image/png".into(),
                    1
                ),
            ]
        );
        // Le corps d’une lettre sans multipart est la partie 1.
        let seule = "Content-Type: application/zip\r\nContent-Disposition: attachment; filename=a.zip\r\n\r\nPK";
        assert_eq!(
            pieces(seule),
            [(
                Some("a.zip".into()),
                "1".into(),
                "application/octet-stream".into(),
                0
            )]
        );
    }

    #[test]
    fn garde_le_type_des_seuls_formats_inertes() {
        for (mime, jeu, attendu) in [
            ("text/plain", Some("UTF-8"), "text/plain; charset=utf-8"),
            (
                "text/plain",
                Some("windows-1252"),
                "text/plain; charset=windows-1252",
            ),
            ("text/plain", Some("x-inconnu\"; a=b"), "text/plain"),
            ("text/plain", None, "text/plain"),
            ("application/pdf", Some("utf-8"), "application/pdf"),
            ("image/webp", None, "image/webp"),
            ("image/svg+xml", None, "application/octet-stream"),
            ("text/html", Some("utf-8"), "application/octet-stream"),
        ] {
            assert_eq!(servi(mime, jeu), attendu, "{mime}");
        }
    }

    // Une lettre commerciale : document complet, feuille de style, colonnes et logo.
    const COMMERCIALE: &str = "<html><head><title>Soldes d’hiver</title>\
        <style>.titre { color: #c0392b } td { padding: 8px }</style>\
        <link rel=stylesheet href=https://suivi.recette.test/style.css>\
        <meta http-equiv=refresh content=0></head>\
        <body bgcolor=#eeeeee><center><table width=600 cellpadding=0 bgcolor=#ffffff>\
        <tr valign=top><td width=300 align=center class=titre style=\"font-size:20px\">\
        <img src=cid:logo width=150 height=50 alt=Logo onload=alert(1)></td>\
        <td><font color=#555 face=Georgia>Tout à moitié prix.</font></td></tr>\
        </table></center></body></html>";

    #[test]
    fn garde_les_styles_et_les_dimensions_que_l_expediteur_a_donnes() {
        let (html, images) = assainir(COMMERCIALE, HashMap::from([("logo".into(), 2)]));
        for present in [
            "<style>.titre { color: #c0392b } td { padding: 8px }</style>",
            "<center><table width=\"600\" cellpadding=\"0\" bgcolor=\"#ffffff\">",
            "<tr valign=\"top\">",
            "<td width=\"300\" align=\"center\" class=\"titre\" style=\"font-size:20px\">",
            "<img src=\"cid:pli-0\" width=\"150\" height=\"50\" alt=\"Logo\">",
            "<font color=\"#555\" face=\"Georgia\">Tout à moitié prix.</font>",
        ] {
            assert!(html.contains(present), "{present} absent de {html}");
        }
        assert_eq!(images, [Image::Integree { partie: 2 }]);
        // Ni titre devenu texte, ni feuille distante, ni redirection, ni script.
        for absent in [
            "Soldes",
            "<link",
            "suivi.recette.test",
            "refresh",
            "onload",
            "alert",
        ] {
            assert!(!html.contains(absent), "{absent} présent dans {html}");
        }
    }

    #[test]
    fn une_lettre_ecrite_ne_garde_ni_style_ni_dimension() {
        let html = assainir_redaction(COMMERCIALE);
        for absent in [
            "<style", "style=", "class=", "width=", "bgcolor", "<center", "<font", "<img",
        ] {
            assert!(!html.contains(absent), "{absent} présent dans {html}");
        }
        assert!(html.contains("Tout à moitié prix."));
    }
}
