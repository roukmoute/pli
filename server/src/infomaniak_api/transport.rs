//! Une requête HTTP/1.1 par connexion : TLS vérifié vers l’hébergeur, en clair seulement vers
//! une adresse de bouclage quand les profils de test sont permis.
use std::{net::IpAddr, path::Path, time::Duration};

use bytes::Bytes;
use http_body_util::{BodyExt, Full, Limited};
use hyper::{
    Method, Request, Response,
    body::Incoming,
    header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE, HOST, LOCATION, USER_AGENT},
};
use hyper_util::rt::TokioIo;
use tokio::{
    io::{AsyncRead, AsyncWrite, AsyncWriteExt},
    net::TcpStream,
};
use tokio_rustls::{TlsConnector, rustls::pki_types::ServerName};

use super::Refus;

/// Au-delà, l’hébergeur est tenu pour indisponible.
const DELAI: Duration = Duration::from_secs(10);
/// Taille maximale d’une réponse lue.
const TAILLE_MAX: usize = 1 << 20;
/// Durée maximale d’un téléchargement, redirections comprises.
const DELAI_TELECHARGEMENT: Duration = Duration::from_secs(300);
/// Redirections suivies au plus par un téléchargement.
const REDIRECTIONS_MAX: usize = 3;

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

    /// L’origine d’une redirection : `https`, ou `http` vers le bouclage des tests. Rend aussi
    /// la cible de la requête, chemin et paramètres compris.
    fn redirection(&self, lieu: &str, local: bool) -> Option<(Self, String)> {
        let uri: hyper::Uri = lieu.parse().ok()?;
        if uri.scheme().is_none() && uri.authority().is_none() {
            // Un chemin seul reste chez le même hôte.
            let cible = uri.path_and_query()?.as_str().to_owned();
            return cible.starts_with('/').then(|| {
                (
                    Self {
                        prefixe: String::new(),
                        ..self.clone()
                    },
                    cible,
                )
            });
        }
        Self::absolue(&uri, local)
    }

    /// L’origine d’une URL absolue, aux mêmes conditions que [`Base::lire`], et sa cible :
    /// chemin et paramètres compris.
    fn absolue(uri: &hyper::Uri, local: bool) -> Option<(Self, String)> {
        let cible = uri.path_and_query()?.as_str().to_owned();
        let sans_parametres = format!("{}://{}{}", uri.scheme_str()?, uri.authority()?, uri.path());
        let base = Self::lire(&sans_parametres, local)?;
        Some((
            Self {
                prefixe: String::new(),
                ..base
            },
            cible,
        ))
    }

    /// Même schéma, même hôte et même port : le jeton peut y suivre la requête.
    fn meme_origine(&self, autre: &Self) -> bool {
        self.chiffree == autre.chiffree && self.hote == autre.hote && self.port == autre.port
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
        let reponse = joindre(base, tls, requete).await?;
        lire(reponse).await
    };
    tokio::time::timeout(DELAI, echange)
        .await
        .map_err(|_| Refus::Indisponible)?
}

/// Envoie une requête vers une URL absolue et rend la réponse entière, quel que soit son
/// statut : une redirection n’est pas suivie. Comme pour une base, `https`, ou `http` vers
/// le bouclage des tests si `local`.
pub(crate) async fn envoyer(
    tls: &TlsConnector,
    requete: Request<Vec<u8>>,
    local: bool,
) -> Result<Response<Bytes>, Refus> {
    let (mut parties, corps) = requete.into_parts();
    let (base, cible) = Base::absolue(&parties.uri, local).ok_or(Refus::Indisponible)?;
    parties.uri = cible.parse().map_err(|_| Refus::Indisponible)?;
    let hote = base.autorite().parse().map_err(|_| Refus::Indisponible)?;
    parties.headers.insert(HOST, hote);
    parties
        .headers
        .insert(USER_AGENT, hyper::header::HeaderValue::from_static("Pli"));
    let requete = Request::from_parts(parties, Full::new(Bytes::from(corps)));
    let echange = async {
        let (parties, corps) = joindre(&base, tls, requete).await?.into_parts();
        let corps = Limited::new(corps, TAILLE_MAX)
            .collect()
            .await
            .map_err(|_| Refus::Indisponible)?
            .to_bytes();
        Ok(Response::from_parts(parties, corps))
    };
    tokio::time::timeout(DELAI, echange)
        .await
        .map_err(|_| Refus::Indisponible)?
}

/// Le corps d’une réponse 2xx, ou le refus que dit son statut.
async fn lire(reponse: Response<Incoming>) -> Result<Bytes, Refus> {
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

/// Envoie la requête sur ce flux et rend la réponse, corps à lire.
async fn repondre<F>(flux: F, requete: Request<Full<Bytes>>) -> Result<Response<Incoming>, Refus>
where
    F: AsyncRead + AsyncWrite + Send + Unpin + 'static,
{
    let (mut envoi, connexion) = hyper::client::conn::http1::handshake(TokioIo::new(flux))
        .await
        .map_err(|_| Refus::Indisponible)?;
    // La connexion se ferme d’elle-même une fois l’envoi abandonné.
    tokio::spawn(connexion);
    envoi
        .send_request(requete)
        .await
        .map_err(|_| Refus::Indisponible)
}

/// Ouvre la connexion vers la base et y envoie la requête.
async fn joindre(
    base: &Base,
    tls: &TlsConnector,
    requete: Request<Full<Bytes>>,
) -> Result<Response<Incoming>, Refus> {
    let flux = TcpStream::connect((base.hote.as_str(), base.port))
        .await
        .map_err(|_| Refus::Indisponible)?;
    if !base.chiffree {
        return repondre(flux, requete).await;
    }
    let nom = ServerName::try_from(base.hote.clone()).map_err(|_| Refus::Indisponible)?;
    let flux = tls
        .connect(nom, flux)
        .await
        .map_err(|_| Refus::Indisponible)?;
    repondre(flux, requete).await
}

/// Pourquoi un téléchargement n’a pas abouti.
#[derive(Debug)]
pub(crate) enum Echec {
    /// L’hébergeur refuse, ou son contenu n’a pas la taille annoncée.
    Refus(Refus),
    /// Le fichier local n’a pas pu s’écrire.
    Disque(std::io::Error),
}

impl From<Refus> for Echec {
    fn from(refus: Refus) -> Self {
        Self::Refus(refus)
    }
}

/// Télécharge `chemin` dans le fichier `vers`, qui doit faire exactement `attendu` octets.
/// Une redirection est suivie ; le jeton ne la suit que vers la même origine. `local`
/// permet, comme pour la base, `http` vers le bouclage des tests.
pub(super) async fn telecharger(
    base: &Base,
    tls: &TlsConnector,
    chemin: &str,
    jeton: &str,
    (vers, attendu): (&Path, u64),
    local: bool,
) -> Result<(), Echec> {
    let travail = async {
        let mut ici = base.clone();
        let mut cible = format!("{}{chemin}", base.prefixe);
        for _ in 0..=REDIRECTIONS_MAX {
            let mut requete = Request::builder()
                .method(Method::GET)
                .uri(&cible)
                .header(HOST, ici.autorite())
                .header(ACCEPT, "*/*")
                .header(USER_AGENT, "Pli");
            if ici.meme_origine(base) {
                requete = requete.header(AUTHORIZATION, format!("Bearer {jeton}"));
            }
            let requete = requete
                .body(Full::new(Bytes::new()))
                .map_err(|_| Refus::Indisponible)?;
            let reponse = joindre(&ici, tls, requete).await?;
            let statut = reponse.status();
            if statut.is_redirection() {
                let lieu = reponse
                    .headers()
                    .get(LOCATION)
                    .and_then(|v| v.to_str().ok())
                    .ok_or(Refus::Indisponible)?;
                (ici, cible) = ici.redirection(lieu, local).ok_or(Refus::Indisponible)?;
                continue;
            }
            if !statut.is_success() {
                return Err(Echec::Refus(Refus::du_statut(statut.as_u16())));
            }
            return ecrire(reponse.into_body(), vers, attendu).await;
        }
        Err(Echec::Refus(Refus::Indisponible))
    };
    tokio::time::timeout(DELAI_TELECHARGEMENT, travail)
        .await
        .map_err(|_| Echec::Refus(Refus::Indisponible))?
}

/// Écrit le corps au fil de son arrivée, sans dépasser la taille annoncée.
async fn ecrire(mut corps: Incoming, vers: &Path, attendu: u64) -> Result<(), Echec> {
    let mut fichier = tokio::fs::File::create(vers).await.map_err(Echec::Disque)?;
    let mut recu: u64 = 0;
    while let Some(trame) = corps.frame().await {
        let trame = trame.map_err(|_| Refus::Indisponible)?;
        let Ok(donnees) = trame.into_data() else {
            continue;
        };
        recu += donnees.len() as u64;
        if recu > attendu {
            return Err(Echec::Refus(Refus::Indisponible));
        }
        fichier.write_all(&donnees).await.map_err(Echec::Disque)?;
    }
    if recu != attendu {
        return Err(Echec::Refus(Refus::Indisponible));
    }
    fichier.flush().await.map_err(Echec::Disque)?;
    Ok(())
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
