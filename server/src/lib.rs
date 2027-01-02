mod absence;
mod admin;
mod brouillons;
mod clips;
mod db;
mod destinataires;
mod fichiers;
mod flux;
mod formation;
mod horloge;
mod http;
mod identites;
mod infomaniak_api;
mod journal;
mod kdrive;
mod lecture;
mod liens;
mod mes_fichiers;
mod modeles;
mod operations;
mod pages;
mod preferences;
mod recherche;
mod recyclage;
mod regles;
mod remontees;
pub mod sauvegarde;
mod session;
mod sync;
#[cfg(test)]
mod test_support;
mod tri;
mod workflows;

use std::{path::Path, sync::Arc};

pub use admin::AdminConfig;
#[cfg(feature = "fausse-api")]
pub use infomaniak_api::fausse::servir as servir_fausse_api_infomaniak;
use tokio::net::TcpListener;

pub type Error = Box<dyn std::error::Error + Send + Sync>;

pub fn init_logging(
    writer: impl for<'a> tracing_subscriber::fmt::MakeWriter<'a> + Send + Sync + 'static,
) {
    use tracing_subscriber::{filter::Targets, layer::SubscriberExt, util::SubscriberInitExt};
    // Les traces de protocole des bibliothèques peuvent inclure les commandes de connexion.
    tracing_subscriber::registry()
        .with(Targets::new().with_target("webmail_server", tracing::Level::INFO))
        .with(tracing_subscriber::fmt::layer().with_writer(writer))
        // L’administration relit les dernières lignes, adresses masquées.
        .with(journal::couche(journal::Tampon))
        .init();
}

pub async fn serve(listener: TcpListener, data_dir: &Path) -> Result<(), Error> {
    serve_with_admin(listener, data_dir, AdminConfig::from_env()).await
}

pub async fn serve_with_admin(
    listener: TcpListener,
    data_dir: &Path,
    admin: AdminConfig,
) -> Result<(), Error> {
    let db = Arc::new(db::Database::open(data_dir)?);
    let sessions = session::SessionConfig::charger(data_dir, &db)?;
    session::installation::annoncer(&db, &sessions)?;
    let router = http::router(db, admin, sessions)?;
    tracing::info!(address = %listener.local_addr()?, "Serveur prêt");
    axum::serve(
        listener,
        router.into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .await?;
    Ok(())
}
