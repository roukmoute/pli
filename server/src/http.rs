use std::{path::PathBuf, sync::Arc};

use axum::{
    Json, Router,
    extract::{Request, State},
    http::{HeaderName, HeaderValue, StatusCode, header::CACHE_CONTROL},
    middleware::{self, Next},
    response::Response,
    routing::get,
};
use serde::Serialize;
use tower_http::{
    compression::CompressionLayer,
    services::{ServeDir, ServeFile},
    set_header::SetResponseHeaderLayer,
};

use crate::{AdminConfig, Error, admin, db::Database, session, sync};

pub fn router(
    db: Arc<Database>,
    config: AdminConfig,
    sessions: session::SessionConfig,
) -> Result<Router, Error> {
    let sync = Arc::new(sync::Synchronizer::start(
        db.clone(),
        sessions.key.clone(),
        config.allow_test,
    )?);
    let infomaniak = crate::infomaniak_api::Api::new(
        config
            .infomaniak_api
            .as_deref()
            .unwrap_or(crate::infomaniak_api::API_INFOMANIAK),
        config.allow_test,
    )?;
    let federation = Arc::new(session::federation::Http::new(config.allow_test)?);
    let regles = crate::regles::Regles::new(infomaniak.clone(), sessions.key.clone());
    let absences = crate::absence::Absences::new(infomaniak.clone(), sessions.key.clone());
    let kdrive = crate::kdrive::Integration::new(infomaniak, sessions.key.clone());
    session::reprendre_purge(&db);
    let cle = sessions.key.clone();
    let lecteur = sync.lecteur();
    let pages = crate::pages::PageConfig::from_env()?;
    let quota = crate::mes_fichiers::quota::Quota::from_env()?;
    let limite = crate::brouillons::Limite::from_env()?;
    let api = Router::new()
        .merge(crate::lecture::router(lecteur.clone()))
        .merge(crate::operations::router(lecteur.clone()))
        .merge(crate::brouillons::router(lecteur.clone(), limite, quota))
        .merge(sync::dossiers(lecteur.clone()))
        .merge(session::router(
            db.clone(),
            sessions,
            config.allow_test,
            sync.clone(),
            federation.clone(),
        ))
        .merge(crate::pages::router(pages))
        .merge(crate::preferences::router(pages))
        .merge(crate::pages::changements::router())
        .merge(crate::recyclage::router(db.clone(), lecteur.clone()))
        .merge(crate::remontees::router())
        .merge(crate::flux::router())
        .merge(crate::formation::router())
        .merge(crate::recherche::router(lecteur))
        .merge(crate::destinataires::router())
        .merge(crate::fichiers::router())
        .merge(crate::mes_fichiers::router(quota))
        .merge(crate::liens::router())
        .merge(crate::modeles::router())
        .merge(crate::clips::router())
        .merge(crate::workflows::router())
        .merge(crate::tri::router())
        .merge(crate::regles::router(regles))
        .merge(crate::absence::router(absences))
        .merge(crate::kdrive::router(kdrive, limite, quota))
        .merge(crate::identites::router())
        .nest(
            "/admin/v1",
            admin::router(db.clone(), config, sync, (cle, federation)),
        )
        .route("/v1/health", get(health))
        .fallback(async || api_error(StatusCode::NOT_FOUND, "not_found", "Route API inconnue."))
        .method_not_allowed_fallback(async || {
            api_error(
                StatusCode::METHOD_NOT_ALLOWED,
                "method_not_allowed",
                "Méthode non autorisée.",
            )
        })
        .layer(SetResponseHeaderLayer::overriding(
            CACHE_CONTROL,
            HeaderValue::from_static("no-store"),
        ))
        .layer(middleware::from_fn(temps_serveur))
        .with_state(db.clone());
    let root = std::env::var_os("WEBMAIL_WEB_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("web/dist"));
    // Un lien de partage s’ouvre sans session, hors de l’API.
    let partage = db.clone();
    let files = fichiers(db, &root);
    Ok(Router::new()
        .nest("/api", api)
        .route("/p/{jeton}", get(crate::liens::ouvrir).with_state(partage))
        .fallback_service(files))
}

/// Fichiers de l’application servis depuis `root` : chaque écran mène à `index.html`.
fn fichiers(db: Arc<Database>, root: &std::path::Path) -> Router {
    let mut files = Router::new();
    for path in [
        "/admin",
        "/admin/",
        "/compte",
        "/compte/ajouter",
        "/reception",
        "/reception/boite",
        "/flux",
        "/justificatifs",
        "/favoris",
        "/correspondant",
        "/repondre-plus-tard",
        "/repondre-plus-tard/a-la-suite",
        "/de-cote",
        "/recyclage",
        "/recyclage/presentation",
        "/nouveaux-expediteurs",
        "/formation",
        "/historique-du-tri",
        "/dossier/{id}",
        "/fil/{fil}",
        "/fil/{fil}/message/{id}",
        "/message/{fil}/{id}",
        "/ecrire",
        "/ecrire/{id}",
        "/brouillons",
        "/envois",
        "/remontees",
        "/recherche",
        "/clips",
        "/workflows",
        "/workflows/{id}",
        "/fichiers",
        "/fichiers/mes-fichiers",
        "/regles",
        "/absence",
        "/reglages",
    ] {
        files = files.route_service(path, ServeFile::new(root.join("index.html")));
    }
    files
        .fallback_service(ServeDir::new(root))
        .layer(middleware::from_fn(cache_static))
        .layer(middleware::from_fn_with_state(db, contexte_navigation))
        // L’application part compressée vers le navigateur qui l’accepte : une première
        // page à froid transfère trois fois moins d’octets.
        .layer(CompressionLayer::new())
}

#[derive(Serialize)]
struct Health {
    status: &'static str,
}

#[derive(Serialize)]
pub(crate) struct ErrorBody {
    code: &'static str,
    message: &'static str,
}

pub(crate) type ApiError = (StatusCode, Json<ErrorBody>);

pub(crate) fn api_error(status: StatusCode, code: &'static str, message: &'static str) -> ApiError {
    (status, Json(ErrorBody { code, message }))
}

pub(crate) fn unavailable(error: impl Into<Error>) -> ApiError {
    let error = error.into();
    if disque_plein(&error) {
        tracing::error!(%error, "Disque plein : écriture refusée");
        return api_error(
            StatusCode::INSUFFICIENT_STORAGE,
            "disque_plein",
            "Le serveur n’a plus de place pour enregistrer cette modification.",
        );
    }
    tracing::error!(%error, "Accès SQLite indisponible");
    api_error(
        StatusCode::SERVICE_UNAVAILABLE,
        "database_unavailable",
        "Base de données indisponible.",
    )
}

// SQLite rend SQLITE_FULL quand sa base ou son journal ne peut plus grandir ; un fichier
// rend ENOSPC. Rien n’a été écrit : la modification peut se refaire une fois la place libérée.
fn disque_plein(error: &Error) -> bool {
    let sqlite = error
        .downcast_ref::<rusqlite::Error>()
        .and_then(rusqlite::Error::sqlite_error_code);
    let fichier = error
        .downcast_ref::<std::io::Error>()
        .map(std::io::Error::kind);
    sqlite == Some(rusqlite::ErrorCode::DiskFull)
        || fichier == Some(std::io::ErrorKind::StorageFull)
}

async fn health(State(db): State<Arc<Database>>) -> Result<Json<Health>, ApiError> {
    tokio::task::spawn_blocking(move || -> Result<(), Error> {
        db.reader()?
            .query_row("PRAGMA user_version", [], |_| Ok(()))?;
        Ok(())
    })
    .await
    .map_err(unavailable)?
    .map_err(unavailable)?;
    Ok(Json(Health { status: "ok" }))
}

pub(crate) async fn contexte_navigation(
    State(db): State<Arc<Database>>,
    request: Request,
    next: Next,
) -> Response {
    use axum::http::header::{CONTENT_TYPE, COOKIE, VARY};
    #[derive(serde::Deserialize)]
    struct Navigation {
        boite: Option<i64>,
    }
    let boite = axum::extract::Query::<Navigation>::try_from_uri(request.uri())
        .ok()
        .and_then(|q| q.boite);
    let entetes = request
        .headers()
        .contains_key(COOKIE)
        .then(|| request.headers().clone());
    let mut response = next.run(request).await;
    let html = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.starts_with("text/html"));
    if html {
        response
            .headers_mut()
            .insert(VARY, HeaderValue::from_static("Cookie"));
        if let Some(entetes) = entetes {
            let contexte = session::contexte_compte(db, &entetes, boite)
                .await
                .unwrap_or_default();
            let mesure = format!("pli;desc=\"{contexte}\"");
            response
                .headers_mut()
                .insert("server-timing", mesure.parse().expect("Contexte numérique"));
            response
                .headers_mut()
                .insert(CACHE_CONTROL, HeaderValue::from_static("private, no-store"));
        }
    }
    response
}

/// Icônes et manifeste que déclare la page, à leur adresse fixe.
const ICONES: [&str; 6] = [
    "/favicon.ico",
    "/icone.svg",
    "/icone-192.png",
    "/icone-512.png",
    "/apple-touch-icon.png",
    "/manifest.webmanifest",
];

async fn cache_static(request: Request, next: Next) -> Response {
    let fingerprinted = has_vite_fingerprint(request.uri().path());
    let icone = ICONES.contains(&request.uri().path());
    let mut response = next.run(request).await;
    let status = response.status();
    let servie = status.is_success() || status == StatusCode::NOT_MODIFIED;
    let policy = if fingerprinted && servie {
        "public, max-age=31536000, immutable"
    } else if icone && servie {
        // Chromium relit l’icône de l’onglet à chaque navigation de l’application : un jour
        // de cache lui évite de revenir au serveur, sans figer une icône qui changerait.
        "public, max-age=86400"
    } else {
        "no-cache"
    };
    response
        .headers_mut()
        .insert(CACHE_CONTROL, HeaderValue::from_static(policy));
    response
}

/// Annonce à chaque réponse de l’API la durée de son traitement, en millisecondes
/// (`Server-Timing`) : les mesures du navigateur séparent ainsi le temps du serveur de
/// l’attente réseau.
async fn temps_serveur(request: Request, next: Next) -> Response {
    let debut = std::time::Instant::now();
    let mut response = next.run(request).await;
    let duree = debut.elapsed().as_secs_f64() * 1000.0;
    response.headers_mut().insert(
        HeaderName::from_static("server-timing"),
        HeaderValue::try_from(format!("app;dur={duree:.1}")).expect("durée en ASCII"),
    );
    response
}

fn has_vite_fingerprint(path: &str) -> bool {
    let Some((name, _)) = path
        .strip_prefix("/assets/")
        .and_then(|file| file.rsplit_once('.'))
    else {
        return false;
    };
    // Vite produit [name]-[hash].[ext] avec huit caractères base64 URL.
    let Some([b'-', hash @ ..]) = name.as_bytes().last_chunk::<9>() else {
        return false;
    };
    hash.iter()
        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

#[cfg(test)]
mod tests {
    use axum::{body::Body, http::header::CONTENT_TYPE};
    use tower::ServiceExt;

    use super::*;
    use crate::test_support::TestApp;

    #[test]
    fn un_disque_plein_se_dit_clairement_sans_masquer_les_autres_pannes() {
        let sqlite = |code| rusqlite::Error::SqliteFailure(rusqlite::ffi::Error::new(code), None);
        let fichier = |nature| std::io::Error::from(nature);
        for plein in [
            Error::from(sqlite(rusqlite::ffi::SQLITE_FULL)),
            Error::from(fichier(std::io::ErrorKind::StorageFull)),
        ] {
            let (statut, Json(corps)) = unavailable(plein);
            assert_eq!(statut, StatusCode::INSUFFICIENT_STORAGE);
            assert_eq!(corps.code, "disque_plein");
        }
        for autre in [
            Error::from(sqlite(rusqlite::ffi::SQLITE_BUSY)),
            Error::from(fichier(std::io::ErrorKind::PermissionDenied)),
            Error::from("Clé absente"),
        ] {
            let (statut, Json(corps)) = unavailable(autre);
            assert_eq!(statut, StatusCode::SERVICE_UNAVAILABLE);
            assert_eq!(corps.code, "database_unavailable");
        }
    }

    #[tokio::test]
    async fn health_returns_ok() -> Result<(), Error> {
        let app = TestApp::new()?;
        let request = Request::get("/api/v1/health").body(Body::empty())?;
        let response = app.router().oneshot(request).await?;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()[CONTENT_TYPE], "application/json");
        Ok(())
    }

    #[tokio::test]
    async fn annonce_le_temps_de_traitement_de_chaque_reponse() -> Result<(), Error> {
        let lente = Router::new()
            .route(
                "/",
                get(|| async {
                    tokio::time::sleep(std::time::Duration::from_millis(30)).await;
                    StatusCode::OK
                }),
            )
            .layer(middleware::from_fn(temps_serveur));
        let response = lente
            .oneshot(Request::get("/").body(Body::empty())?)
            .await?;
        let annonce = response.headers()["server-timing"].to_str()?.to_owned();
        let duree: f64 = annonce
            .strip_prefix("app;dur=")
            .ok_or("durée absente")?
            .parse()?;
        assert!((30.0..1000.0).contains(&duree), "{annonce}");
        let app = TestApp::new()?;
        let sante = Request::get("/api/v1/health").body(Body::empty())?;
        let response = app.router().oneshot(sante).await?;
        assert!(
            response.headers()["server-timing"]
                .to_str()?
                .starts_with("app;dur=")
        );
        Ok(())
    }

    #[tokio::test]
    async fn compresse_les_fichiers_de_l_application_pour_le_navigateur_qui_l_accepte()
    -> Result<(), Error> {
        use axum::{
            body::to_bytes,
            http::header::{ACCEPT_ENCODING, CONTENT_ENCODING},
        };
        let app = TestApp::new()?;
        let racine = tempfile::tempdir()?;
        std::fs::create_dir(racine.path().join("assets"))?;
        let script = "const lettre = 'courrier du jour';\n".repeat(200);
        std::fs::write(racine.path().join("assets/app-Ab12_3-x.js"), &script)?;
        let fichiers = fichiers(app.db.clone(), racine.path());
        let lire = |accepte: Option<&'static str>| {
            let mut requete = Request::get("/assets/app-Ab12_3-x.js");
            if let Some(accepte) = accepte {
                requete = requete.header(ACCEPT_ENCODING, accepte);
            }
            fichiers
                .clone()
                .oneshot(requete.body(Body::empty()).unwrap())
        };
        let compresse = lire(Some("gzip")).await?;
        assert_eq!(compresse.headers()[CONTENT_ENCODING], "gzip");
        let octets = to_bytes(compresse.into_body(), usize::MAX).await?;
        // En-tête d’un flux gzip (RFC 1952).
        assert_eq!(octets[..2], [0x1f, 0x8b]);
        // Sans accord du navigateur, le fichier part tel quel.
        let brut = lire(None).await?;
        assert!(brut.headers().get(CONTENT_ENCODING).is_none());
        assert_eq!(
            to_bytes(brut.into_body(), usize::MAX).await?,
            script.as_bytes()
        );
        Ok(())
    }

    #[tokio::test]
    async fn caches_only_successful_or_revalidated_fingerprinted_assets() -> Result<(), Error> {
        let asset = "/assets/app-Ab12_3-x.js";
        let immutable = "public, max-age=31536000, immutable";
        for (path, status, policy) in [
            (asset, StatusCode::OK, immutable),
            (asset, StatusCode::NOT_MODIFIED, immutable),
            (asset, StatusCode::NOT_FOUND, "no-cache"),
            ("/app-Ab12_3-x.js", StatusCode::OK, "no-cache"),
            ("/assets/app.js", StatusCode::OK, "no-cache"),
            ("/assets/app-Ab12.3-x.js", StatusCode::OK, "no-cache"),
            ("/icone.svg", StatusCode::OK, "public, max-age=86400"),
            (
                "/favicon.ico",
                StatusCode::NOT_MODIFIED,
                "public, max-age=86400",
            ),
            (
                "/manifest.webmanifest",
                StatusCode::OK,
                "public, max-age=86400",
            ),
            ("/icone.svg", StatusCode::NOT_FOUND, "no-cache"),
            ("/icone.svgz", StatusCode::OK, "no-cache"),
        ] {
            let files = Router::new()
                .fallback(move || async move { status })
                .layer(middleware::from_fn(cache_static));
            let response = files
                .oneshot(Request::get(path).body(Body::empty())?)
                .await?;
            assert_eq!(response.headers()[CACHE_CONTROL], policy, "{status} {path}");
        }
        Ok(())
    }
}
