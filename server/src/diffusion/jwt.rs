//! Jetons d’accès Mercure : JWT `at+jwt` signés en HS256 (RFC 9068), avec
//! `authorization_details` pour les sujets permis.
use ring::{
    hmac,
    rand::{SecureRandom, SystemRandom},
};
use serde_json::{Value, json};

const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/// Base64 pour URL, sans remplissage.
pub(super) fn base64url(octets: &[u8]) -> String {
    let mut texte = String::with_capacity(octets.len().div_ceil(3) * 4);
    for bloc in octets.chunks(3) {
        let valeur = bloc.iter().enumerate().fold(0u32, |acc, (rang, &o)| {
            acc | (u32::from(o) << (16 - 8 * rang))
        });
        for rang in 0..=bloc.len() {
            texte.push(char::from(
                ALPHABET[(valeur >> (18 - 6 * rang)) as usize & 63],
            ));
        }
    }
    texte
}

pub(super) fn signer(cle: &hmac::Key, revendications: &Value) -> String {
    let entete = base64url(br#"{"alg":"HS256","typ":"at+jwt"}"#);
    let signe = format!(
        "{entete}.{}",
        base64url(revendications.to_string().as_bytes())
    );
    let signature = hmac::sign(cle, signe.as_bytes());
    format!("{signe}.{}", base64url(signature.as_ref()))
}

/// Un jeton qui permet `action` (`publish` ou `subscribe`) sur ces seuls sujets.
pub(super) fn jeton(
    cle: &hmac::Key,
    (emetteur, audience): (&str, &str),
    action: &str,
    sujets: &[String],
    (maintenant, duree): (i64, i64),
) -> String {
    let mut alea = [0u8; 16];
    let _ = SystemRandom::new().fill(&mut alea);
    let sujets: Vec<Value> = sujets.iter().map(|s| json!({ "match": s })).collect();
    signer(
        cle,
        &json!({
            "iss": emetteur, "sub": emetteur, "client_id": emetteur, "aud": audience,
            "iat": maintenant, "exp": maintenant + duree, "jti": hex::encode(alea),
            "authorization_details": [{
                "type": "https://mercure.rocks/authorization-detail",
                "actions": [action],
                "topics": sujets,
            }],
        }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encode_en_base64_pour_url_sans_remplissage() {
        for (entree, attendu) in [
            (&b""[..], ""),
            (b"f", "Zg"),
            (b"fo", "Zm8"),
            (b"foo", "Zm9v"),
            (b"foob", "Zm9vYg"),
            (&[0xfb, 0xff, 0xbf][..], "-_-_"),
        ] {
            assert_eq!(base64url(entree), attendu);
        }
    }

    #[test]
    fn signe_un_jeton_d_acces_que_la_cle_verifie() {
        let cle = hmac::Key::new(hmac::HMAC_SHA256, b"cle-de-recette-fictive-de-32-oct");
        let jeton = jeton(
            &cle,
            (
                "https://pli.recette.test",
                "https://hub/.well-known/mercure",
            ),
            "subscribe",
            &["urn:pli:compte:3".into()],
            (1_000, 60),
        );
        let (signe, signature) = jeton.rsplit_once('.').unwrap();
        let attendu = base64url(hmac::sign(&cle, signe.as_bytes()).as_ref());
        assert_eq!(signature, attendu);
        let (entete, corps) = signe.split_once('.').unwrap();
        assert_eq!(entete, base64url(br#"{"alg":"HS256","typ":"at+jwt"}"#));
        assert!(
            corps
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        );
    }
}
