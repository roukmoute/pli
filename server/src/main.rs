use std::{env, path::PathBuf};

use tokio::net::TcpListener;
use webmail_server::Error;

#[tokio::main]
async fn main() -> Result<(), Error> {
    webmail_server::init_logging(std::io::stdout);
    let data_dir =
        PathBuf::from(env::var_os("WEBMAIL_DATA_DIR").unwrap_or_else(|| "./data".into()));
    let arguments: Vec<String> = env::args().skip(1).collect();
    if let Some(compte_rendu) = webmail_server::sauvegarde::commande(&arguments, &data_dir)? {
        println!("{compte_rendu}");
        return Ok(());
    }
    let listen = env::var("WEBMAIL_LISTEN").unwrap_or_else(|_| "127.0.0.1:8080".into());
    webmail_server::serve(TcpListener::bind(listen).await?, &data_dir).await
}
