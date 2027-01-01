use std::{net::IpAddr, time::Duration};

use ammonia::{
    Url,
    url::{Host, Position},
};
use bytes::Bytes;
use http_body_util::{BodyExt, Empty, Limited};
use hyper::{
    Request, StatusCode,
    header::{CACHE_CONTROL, CONTENT_TYPE, HOST, USER_AGENT},
};
use hyper_util::rt::TokioIo;
use tokio::{
    io::{AsyncRead, AsyncWrite},
    net::{TcpStream, lookup_host},
};
use tokio_rustls::rustls::pki_types::ServerName;

use super::Photo;

const MAX: usize = 2 * 1024 * 1024;

fn publique(ip: IpAddr) -> bool {
    if !crate::admin::publique(ip) {
        return false;
    }
    // Écarter aussi les réseaux de documentation, de transition et de protocole.
    match ip.to_canonical() {
        IpAddr::V4(v) => !matches!(
            v.octets(),
            [192, 88, 99, _] | [198, 51, 100, _] | [203, 0, 113, _]
        ),
        IpAddr::V6(v) => !matches!(v.segments(), [0x2001, ..=0x1ff | 0xdb8, ..] | [0x3fff, ..]),
    }
}

fn domaine(url: &Url) -> Option<&str> {
    let Host::Domain(nom) = url.host()? else {
        return None;
    };
    // Le parseur normalise les ports par défaut. Ne pas résoudre les noms locaux.
    if url.port().is_some() || !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    let (_, suffixe) = nom.rsplit_once('.')?;
    match suffixe {
        "" | "localhost" | "local" | "internal" | "home" | "arpa" | "onion" => None,
        _ => Some(nom),
    }
}

pub(super) async fn charger(source: &str) -> Option<(Photo, Option<Duration>)> {
    let url = Url::parse(source).ok()?;
    let port = match url.scheme() {
        "http" => 80,
        "https" => 443,
        _ => return None,
    };
    let nom = domaine(&url)?;
    let flux = joindre(nom, port).await?;
    echanger(flux, &url).await
}

async fn joindre(nom: &str, port: u16) -> Option<TcpStream> {
    let cibles: Vec<_> = lookup_host((nom, port))
        .await
        .ok()?
        .filter(|a| publique(a.ip()))
        .collect();
    // Une seule résolution. La connexion utilise les adresses contrôlées, sans
    // mandataire système ni redirection. Le nom reste celui du certificat.
    TcpStream::connect(&cibles[..]).await.ok()
}

async fn echanger<F: AsyncRead + AsyncWrite + Unpin + Send + 'static>(
    flux: F,
    url: &Url,
) -> Option<(Photo, Option<Duration>)> {
    if url.scheme() == "http" {
        return demander(flux, url).await;
    }
    let tls = mail_send::smtp::tls::build_tls_connector(false).ok()?;
    let serveur = ServerName::try_from(url.host_str()?.to_owned()).ok()?;
    demander(tls.connect(serveur, flux).await.ok()?, url).await
}

async fn demander<F: AsyncRead + AsyncWrite + Unpin + Send + 'static>(
    flux: F,
    url: &Url,
) -> Option<(Photo, Option<Duration>)> {
    let requete = Request::get(&url[Position::BeforePath..Position::AfterQuery])
        .header(HOST, url.host_str()?)
        .header(USER_AGENT, "Pli-Images/1")
        .body(Empty::<Bytes>::new())
        .ok()?;
    let (mut client, connexion) = hyper::client::conn::http1::handshake(TokioIo::new(flux))
        .await
        .ok()?;
    tokio::spawn(connexion);
    let reponse = client.send_request(requete).await.ok()?;
    if reponse.status() != StatusCode::OK {
        return None;
    }
    let entetes = reponse.headers();
    let mime = entetes
        .get(CONTENT_TYPE)?
        .to_str()
        .ok()?
        .split(';')
        .next()?
        .trim()
        .to_ascii_lowercase();
    let delai = duree(
        entetes
            .get_all(CACHE_CONTROL)
            .iter()
            .filter_map(|v| v.to_str().ok()),
    );
    let octets = Limited::new(reponse.into_body(), MAX)
        .collect()
        .await
        .ok()?
        .to_bytes();
    let mime = format_image(&mime, &octets)?;
    Some((Photo { mime, octets }, delai))
}

fn format_image(mime: &str, octets: &[u8]) -> Option<&'static str> {
    match (mime, octets) {
        ("image/png", [137, 80, 78, 71, 13, 10, 26, 10, ..]) => Some("image/png"),
        ("image/jpeg", [255, 216, 255, ..]) => Some("image/jpeg"),
        ("image/gif", [b'G', b'I', b'F', b'8', b'7' | b'9', b'a', ..]) => Some("image/gif"),
        (
            "image/webp",
            [
                b'R',
                b'I',
                b'F',
                b'F',
                _,
                _,
                _,
                _,
                b'W',
                b'E',
                b'B',
                b'P',
                ..,
            ],
        ) => Some("image/webp"),
        _ => None,
    }
}

// Réutiliser seulement les réponses pour lesquelles le site indique une durée.
fn duree<'a>(valeurs: impl Iterator<Item = &'a str>) -> Option<Duration> {
    let mut secondes = None;
    for directive in valeurs.flat_map(|v| v.split(',')) {
        let valeur = directive.trim().to_ascii_lowercase();
        match valeur.split('=').next()? {
            "no-store" | "no-cache" | "private" => return None,
            "max-age" => {
                secondes = Some(
                    valeur
                        .strip_prefix("max-age=")?
                        .parse::<u64>()
                        .ok()?
                        .min(600),
                )
            }
            _ => {}
        }
    }
    secondes.map(Duration::from_secs)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[test]
    fn exclut_les_adresses_locales_reservees_et_litterales() {
        for ip in [
            "127.0.0.1",
            "169.254.169.254",
            "::ffff:10.1.1.3",
            "::1",
            "fc00::1",
            "2001:db8::1",
            "2001:1::1",
            "2001:1ff::1",
            "3fff::1",
            "192.88.99.5",
            "198.51.100.1",
            "203.0.113.7",
        ] {
            assert!(!publique(ip.parse().unwrap()), "{ip}");
        }
        for ip in ["1.1.1.1", "2606:4700:4700::1111"] {
            assert!(publique(ip.parse().unwrap()));
        }
        for hote in [
            "images.test:8123",
            "a@images.test",
            "a:b@images.test",
            ":secret@images.test",
            "[::1]",
            "127.0.0.1",
            "localhost",
            "site.local",
            "site.localhost",
        ] {
            assert!(domaine(&Url::parse(&format!("https://{hote}/")).unwrap()).is_none());
        }
        assert_eq!(
            domaine(&Url::parse("https://images.test/").unwrap()),
            Some("images.test")
        );
    }

    #[test]
    fn verifie_le_format_et_les_directives_de_cache() {
        for (genre, image) in [
            ("image/gif", b"GIF89a".as_slice()),
            ("image/webp", b"RIFFaaaaWEBP"),
            ("image/jpeg", &[255, 216, 255]),
        ] {
            assert_eq!(format_image(genre, image), Some(genre));
        }
        for directive in ["private", "NO-CACHE", "no-store", "max-age=abc"] {
            assert_eq!(duree(["max-age=12", directive].into_iter()), None);
        }
        assert_eq!(
            duree(["PUBLIC, max-age=800"].into_iter()),
            Some(Duration::from_secs(600))
        );
    }

    // Sur une connexion en mémoire, constater tout ce qui sort du serveur.
    async fn temoin(statut: &str, genre: &str, image: &[u8]) -> Option<(Photo, Option<Duration>)> {
        let (client, mut serveur) = tokio::io::duplex(8192);
        let temoin = async {
            let mut tampon = [0; 512];
            let fin = serveur.read(&mut tampon).await.unwrap();
            let requete = std::str::from_utf8(&tampon[..fin])
                .unwrap()
                .to_ascii_lowercase();
            assert!(requete.starts_with("get /f.png?v=3 http/1.1\r\n"));
            assert!(requete.contains("host: photos.test\r\n"));
            assert!(requete.contains("user-agent: pli-images/1\r\n"));
            assert!(!requete.contains("cookie"));
            assert!(!requete.contains("referer"));
            let entete = format!(
                "HTTP/1.1 {statut}\r\nContent-Type: {genre}\r\nContent-Length: {}\r\nCache-Control: max-age=60\r\n\r\n",
                image.len()
            );
            serveur.write_all(entete.as_bytes()).await.unwrap();
            let _ = serveur.write_all(image).await;
        };
        let cible = Url::parse("http://photos.test/f.png?v=3#fragment").unwrap();
        tokio::join!(temoin, echanger(client, &cible)).1
    }

    #[tokio::test]
    async fn refuse_le_reseau_local_et_ne_replie_jamais_https_sur_http() {
        assert!(charger("ftp://images.test/x").await.is_none());
        assert!(charger("https://127.0.0.1/x").await.is_none());
        assert!(charger("http://images.test:8123/x").await.is_none());
        assert!(joindre("127.0.0.1", 80).await.is_none());
        let (client, mut serveur) = tokio::io::duplex(8192);
        let cible = Url::parse("https://photos.test/f.png").unwrap();
        let temoin = async move {
            let mut tampon = [0; 1];
            serveur.read_exact(&mut tampon).await.unwrap();
            assert_eq!(tampon, [22]); // Premier enregistrement TLS, pas de GET en clair.
        };
        assert!(tokio::join!(temoin, echanger(client, &cible)).1.is_none());
    }

    #[tokio::test]
    async fn refuse_le_certificat_autosigne_meme_si_le_nom_correspond() {
        let (client, serveur) = tokio::io::duplex(8192);
        let cible = Url::parse("https://localhost/photo.png").unwrap();
        let tls = crate::test_support::tls_acceptor();
        let temoin = async move {
            assert!(tls.accept(serveur).await.is_err());
        };
        assert!(tokio::join!(temoin, echanger(client, &cible)).1.is_none());
    }

    #[tokio::test]
    async fn refuse_redirections_contenus_actifs_et_images_trop_lourdes() {
        let png = b"\x89PNG\r\n\x1a\n";
        let (photo, delai) = temoin("200 OK", "image/png", png).await.unwrap();
        assert_eq!(photo.octets.as_ref(), png);
        assert_eq!(delai, Some(Duration::from_secs(60)));
        assert!(temoin("302 Found", "image/png", png).await.is_none());
        assert!(temoin("200 OK", "image/png", b"<html>").await.is_none());
        assert!(temoin("200 OK", "image/svg+xml", b"<svg>").await.is_none());
        let mut photo = vec![255; 2_097_152];
        photo[1] = 216;
        assert!(temoin("200 OK", "image/jpeg", &photo).await.is_some());
        photo.push(0);
        assert!(temoin("200 OK", "image/jpeg", &photo).await.is_none());
    }
}
