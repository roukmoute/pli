//! Entité PGP/MIME construite par le navigateur (RFC 3156). Signée ou chiffrée là où se
//! trouvent les clés, elle part telle quelle sous les en-têtes que compose le serveur.

use mail_parser::MessageParser;

/// Seuls en-têtes qu’une entité peut porter : tout autre deviendrait un en-tête de la lettre.
const PERMIS: [&str; 2] = ["content-type", "content-transfer-encoding"];

/// Type et protocole d’une entité signée ou chiffrée.
const FORMES: [(&str, &str); 2] = [
    ("signed", "application/pgp-signature"),
    ("encrypted", "application/pgp-encrypted"),
];

/// Octets que le relais transmet sans les réécrire : ASCII 7 bits, lignes finies par CRLF.
fn transmissible(entite: &[u8]) -> bool {
    entite.iter().enumerate().all(|(i, &octet)| match octet {
        b'\r' => entite.get(i + 1) == Some(&b'\n'),
        b'\n' => i > 0 && entite[i - 1] == b'\r',
        b'\t' => true,
        _ => (0x20..0x7f).contains(&octet),
    })
}

/// Chaque ligne de l’en-tête suit la précédente ou nomme un en-tête permis, et le type
/// n’y figure qu’une fois.
fn entete_permise(entete: &str) -> bool {
    let mut types = 0;
    let permis = entete.split("\r\n").all(|ligne| {
        if ligne.starts_with([' ', '\t']) {
            return true;
        }
        let Some((nom, _)) = ligne.split_once(':') else {
            return false;
        };
        let nom = nom.to_ascii_lowercase();
        types += usize::from(nom == "content-type");
        PERMIS.contains(&nom.as_str())
    });
    permis && types == 1
}

/// L’entité est transmissible, ne porte que son type et son encodage, et se présente
/// signée ou chiffrée en PGP/MIME, avec le protocole qui va avec.
pub(super) fn valide(entite: &str) -> bool {
    let Some((entete, _)) = entite.split_once("\r\n\r\n") else {
        return false;
    };
    if !transmissible(entite.as_bytes()) || !entete_permise(entete) {
        return false;
    }
    // L’en-tête vérifié porte exactement un type : l’entité se lit et le donne toujours.
    let lettre = MessageParser::default().parse(entite.as_bytes());
    lettre
        .as_ref()
        .and_then(|l| l.content_type())
        .is_some_and(|genre| {
            let protocole = genre.attribute("protocol").map(str::to_ascii_lowercase);
            genre.ctype().eq_ignore_ascii_case("multipart")
                && FORMES.iter().any(|&(forme, attendu)| {
                    genre
                        .subtype()
                        .is_some_and(|s| s.eq_ignore_ascii_case(forme))
                        && protocole.as_deref() == Some(attendu)
                })
        })
}
