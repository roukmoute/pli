//! Fausse API Infomaniak des parcours de bout en bout, avec le jeton et l’hébergement de la
//! recette. Elle écoute sur un port libre de la boucle locale, annonce son adresse sur sa
//! première ligne, puis sert jusqu’à son arrêt.

use std::io::Write;

use tokio::net::TcpListener;

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), pli_acceptance::Error> {
    let ecoute = TcpListener::bind(("127.0.0.1", 0)).await?;
    let mut sortie = std::io::stdout();
    writeln!(sortie, "http://{}", ecoute.local_addr()?)?;
    sortie.flush()?;
    pli_acceptance::servir_fausse_api(ecoute).await?;
    Ok(())
}
