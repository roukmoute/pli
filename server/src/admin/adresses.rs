//! Les hôtes saisis par les invités ne donnent pas accès au réseau interne.
//! La connexion utilise directement le résultat filtré, y compris à la reprise.
use super::{Endpoint, Profile};
use std::{
    io,
    net::{IpAddr, SocketAddr},
    time::Duration,
};

pub(crate) fn publique(ip: IpAddr) -> bool {
    match ip.to_canonical() {
        IpAddr::V4(ip) => !matches!(
            ip.octets(),
            [0 | 10 | 127 | 224..=255, ..]
                | [100, 64..=127, ..]
                | [169, 254, ..]
                | [172, 16..=31, ..]
                | [192, 0 | 168, ..]
                | [198, 18 | 19, ..]
        ),
        IpAddr::V6(ip) => {
            matches!(ip.segments()[0], 0x2001 | 0x2003..=0x3fff)
                && !matches!(ip.segments(), [0x2001, 0, ..])
        }
    }
}

pub(crate) async fn destinations(profil: &Profile, ep: &Endpoint) -> io::Result<Vec<SocketAddr>> {
    let cibles = tokio::time::timeout(
        Duration::from_secs(5),
        tokio::net::lookup_host((ep.host.as_str(), ep.port)),
    )
    .await??;
    // Un profil de domaine, externe ou de recette est défini par l’exploitant.
    let gere = profil.local_test || !profil.domains.is_empty() || profil.external_mailboxes;
    let adresses: Vec<_> = cibles.filter(|a| gere || publique(a.ip())).collect();
    if adresses.is_empty() {
        return Err(io::ErrorKind::NotFound.into());
    }
    Ok(adresses)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn les_profils_prives_ne_sortent_que_sur_internet() {
        for ip in [
            "10.1.1.1",
            "172.16.0.1",
            "192.168.10.1",
            "192.0.0.1",
            "169.254.169.254",
            "127.0.0.1",
            "0.0.0.0",
            "::1",
            "fc00::1",
            "::ffff:127.0.0.1",
            "fe80::1",
            "100.64.1.1",
            "2001:0:1::1",
            "2002:7f00:1::1",
        ] {
            assert!(!publique(ip.parse().unwrap()), "{ip}");
        }
        let mut p = Profile::presets(true).pop().unwrap();
        assert_eq!(
            destinations(&p, &p.imap).await.unwrap(),
            ["127.0.0.1:3993".parse::<SocketAddr>().unwrap()]
        );
        p.domains.clear();
        p.local_test = false;
        assert!(destinations(&p, &p.imap).await.is_err());
        for hote in ["1.1.1.1", "2606:4700:4700::1111"] {
            p.imap.host = hote.into();
            assert_eq!(
                destinations(&p, &p.imap).await.unwrap(),
                [SocketAddr::new(hote.parse().unwrap(), 3993)]
            );
        }
        p.imap.host = "127.0.0.1".into();
        p.external_mailboxes = true;
        assert!(destinations(&p, &p.imap).await.is_ok());
        p.external_mailboxes = false;
        p.domains.push("exemple.test".into());
        assert!(destinations(&p, &p.imap).await.is_ok());
    }
}
