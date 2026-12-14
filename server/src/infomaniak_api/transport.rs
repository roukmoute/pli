//! Une requête HTTP/1.1 par connexion : TLS vérifié vers l’hébergeur, en clair seulement vers
//! une adresse de bouclage quand les profils de test sont permis.
use std::{net::IpAddr, time::Duration};

use bytes::Bytes;
use http_body_util::{BodyExt, Full, Limited};
use hyper::{
    Method, Request,
    header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE, HOST, USER_AGENT},
};
use hyper_util::rt::TokioIo;
use tokio::{
    io::{AsyncRead, AsyncWrite},
    net::TcpStream,
};
use tokio_rustls::{TlsConnector, rustls::pki_types::ServerName};

use super::Refus;

/// Au-delà, l’hébergeur est tenu pour indisponible.
const DELAI: Duration = Duration::from_secs(10);
/// Taille maximale d’une réponse lue.
const TAILLE_MAX: usize = 1 << 20;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Base {
    chiffree: bool,
    hote: String,
    port: u16,
    /// Chemin préfixé à chaque route, sans barre finale.
    prefixe: String,
}

impl Base {
    pub(super) fn lire(url: &str, local: bool) -> Option<Self> {
        let uri: hyper::Uri = url.parse().ok()?;
        let chiffree = match uri.scheme_str()? {
            "https" => true,
            "http" => false,
            _ => return None,
        };
        let hote = uri.host()?.trim_start_matches('[').trim_end_matches(']');
        let bouclage = hote.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback());
        if uri.query().is_some() || !(chiffree || (local && bouclage)) {
            return None;
        }
        Some(Self {
            chiffree,
            hote: hote.to_owned(),
            port: uri.port_u16().unwrap_or(if chiffree { 443 } else { 80 }),
            prefixe: uri.path().trim_end_matches('/').to_owned(),
        })
    }

    fn autorite(&self) -> String {
        let hote = if self.hote.contains(':') {
            format!("[{}]", self.hote)
        } else {
            self.hote.clone()
        };
        format!("{hote}:{}", self.port)
    }
}

/// Envoie la requête et rend le corps d’une réponse 2xx.
pub(super) async fn echanger(
    base: &Base,
    tls: &TlsConnector,
    methode: Method,
    chemin: &str,
    jeton: &str,
    corps: Option<Vec<u8>>,
) -> Result<Bytes, Refus> {
    let mut requete = Request::builder()
        .method(methode)
        .uri(format!("{}{chemin}", base.prefixe))
        .header(HOST, base.autorite())
        .header(AUTHORIZATION, format!("Bearer {jeton}"))
        .header(ACCEPT, "application/json")
        .header(USER_AGENT, "Pli");
    if corps.is_some() {
        requete = requete.header(CONTENT_TYPE, "application/json");
    }
    let requete = requete
        .body(Full::new(Bytes::from(corps.unwrap_or_default())))
        .map_err(|_| Refus::Indisponible)?;
    let echange = async {
        let flux = TcpStream::connect((base.hote.as_str(), base.port))
            .await
            .map_err(|_| Refus::Indisponible)?;
        if !base.chiffree {
            return envoyer(flux, requete).await;
        }
        let nom = ServerName::try_from(base.hote.clone()).map_err(|_| Refus::Indisponible)?;
        let flux = tls
            .connect(nom, flux)
            .await
            .map_err(|_| Refus::Indisponible)?;
        envoyer(flux, requete).await
    };
    tokio::time::timeout(DELAI, echange)
        .await
        .map_err(|_| Refus::Indisponible)?
}

async fn envoyer<F>(flux: F, requete: Request<Full<Bytes>>) -> Result<Bytes, Refus>
where
    F: AsyncRead + AsyncWrite + Send + Unpin + 'static,
{
    let (mut envoi, connexion) = hyper::client::conn::http1::handshake(TokioIo::new(flux))
        .await
        .map_err(|_| Refus::Indisponible)?;
    // La connexion se ferme d’elle-même une fois l’envoi abandonné.
    tokio::spawn(connexion);
    let reponse = envoi
        .send_request(requete)
        .await
        .map_err(|_| Refus::Indisponible)?;
    let statut = reponse.status();
    let corps = Limited::new(reponse.into_body(), TAILLE_MAX)
        .collect()
        .await
        .map_err(|_| Refus::Indisponible)?
        .to_bytes();
    if statut.is_success() {
        Ok(corps)
    } else {
        Err(Refus::du_statut(statut.as_u16()))
    }
}

#[cfg(test)]
mod tests {
    use super::Base;

    fn base(chiffree: bool, hote: &str, port: u16, prefixe: &str) -> Option<Base> {
        Some(Base {
            chiffree,
            hote: hote.into(),
            port,
            prefixe: prefixe.into(),
        })
    }

    #[test]
    fn lit_l_adresse_de_l_api() {
        assert_eq!(
            Base::lire("https://api.infomaniak.com", false),
            base(true, "api.infomaniak.com", 443, "")
        );
        assert_eq!(
            Base::lire("https://relais.example:8443/api/", false),
            base(true, "relais.example", 8443, "/api")
        );
        assert_eq!(
            Base::lire("http://127.0.0.1", true),
            base(false, "127.0.0.1", 80, "")
        );
        let ipv6 = Base::lire("http://[::1]:9000", true);
        assert_eq!(ipv6, base(false, "::1", 9000, ""));
        assert_eq!(ipv6.unwrap().autorite(), "[::1]:9000");
        assert_eq!(
            Base::lire("https://api.infomaniak.com", false)
                .unwrap()
                .autorite(),
            "api.infomaniak.com:443"
        );
    }

    #[test]
    fn refuse_le_clair_hors_du_bouclage_des_tests() {
        for (url, local) in [
            ("http://127.0.0.1:9000", false),
            ("http://localhost:9000", true),
            ("http://10.0.0.1", true),
            ("ftp://127.0.0.1", true),
            ("https://api.infomaniak.com/?jeton=1", false),
            ("/1/mail_hostings", true),
            ("pas une adresse", true),
        ] {
            assert_eq!(Base::lire(url, local), None, "{url}");
        }
    }
}
