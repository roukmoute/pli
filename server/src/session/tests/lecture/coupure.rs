//! Une lecture que la messagerie coupe avant de livrer le corps se rejoue une fois, sur
//! une nouvelle connexion. GreenMail ferme ainsi une session quand un autre client change
//! les indicateurs du dossier pendant la commande : c’est le cas du marquage « lu » qui
//! part avec la lecture d’une lettre non lue.

use std::time::Duration;
use tokio::{task::JoinHandle, time::timeout};

use super::*;

/// Manière dont la messagerie ferme une connexion sans répondre à la demande du corps.
enum Fermeture {
    /// Fin TLS annoncée (`close_notify`), comme GreenMail après une commande en échec.
    Annoncee,
    /// Flux arrêté net, sans fin TLS, comme une connexion perdue.
    Brutale,
}

// Ouvre la session et examine la Réception, puis lit la demande du corps et ferme la
// connexion sans y répondre.
async fn couper(socket: tokio::net::TcpStream, fermeture: Fermeture) {
    let mut io = BufReader::new(tls_acceptor().accept(socket).await.unwrap());
    io.write_all(b"* OK recette\r\n").await.unwrap();
    for (commande, reponse) in selection("EXAMINE", 1) {
        let mut ligne = String::new();
        io.read_line(&mut ligne).await.unwrap();
        let (etiquette, recue) = ligne.trim_end().split_once(' ').unwrap();
        assert_eq!(recue, commande);
        io.write_all(reponse.replace("{tag}", etiquette).as_bytes())
            .await
            .unwrap();
        io.flush().await.unwrap();
    }
    let mut ligne = String::new();
    io.read_line(&mut ligne).await.unwrap();
    assert!(ligne.ends_with(" UID FETCH 3 (UID BODY.PEEK[])\r\n"));
    if let Fermeture::Annoncee = fermeture {
        io.shutdown().await.unwrap();
    }
}

// Messagerie qui coupe chaque connexion de `coupures` à la demande du corps, puis sert
// le corps à la connexion suivante. Rend vrai si cette connexion est venue.
fn messagerie_coupee(listener: TcpListener, coupures: Vec<Fermeture>) -> JoinHandle<bool> {
    tokio::spawn(async move {
        for fermeture in coupures {
            couper(listener.accept().await.unwrap().0, fermeture).await;
        }
        let Ok(suivante) = timeout(Duration::from_millis(300), listener.accept()).await else {
            return false;
        };
        dialogue(suivante.unwrap().0, corps(3)).await;
        true
    })
}

async fn lire_apres(coupures: Vec<Fermeture>) -> Result<(Value, bool), Error> {
    let app = TestApp::new()?;
    let router = routes(&app, true, config());
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let cookie = preparer(&app, listener.local_addr()?.port())?;
    let messagerie = messagerie_coupee(listener, coupures);
    let lu = request(&router, Method::GET, ID, Some(&cookie), Value::Null).await;
    assert_eq!(lu.status, StatusCode::OK);
    Ok((
        lu.body["etat"].clone(),
        timeout(Duration::from_secs(2), messagerie).await??,
    ))
}

#[tokio::test]
async fn une_lecture_coupee_par_la_messagerie_reprend_sur_une_nouvelle_connexion()
-> Result<(), Error> {
    for fermeture in [Fermeture::Annoncee, Fermeture::Brutale] {
        assert_eq!(
            lire_apres(vec![fermeture]).await?,
            (json!("disponible"), true)
        );
    }
    Ok(())
}

#[tokio::test]
async fn une_lecture_coupee_deux_fois_reste_indisponible_sans_troisieme_essai() -> Result<(), Error>
{
    let coupures = vec![Fermeture::Annoncee, Fermeture::Brutale];
    assert_eq!(lire_apres(coupures).await?, (json!("indisponible"), false));
    Ok(())
}
