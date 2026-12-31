//! Les images distantes demandées par le lecteur passent par Pli. Le navigateur
//! fournit seulement le numéro d'une image dans le rendu assaini de sa lettre.
#[cfg(test)]
mod tests;
mod transport;

use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use axum::{
    Extension, Json, Router,
    extract::{Path, State},
    response::Response,
    routing::post,
};
use bytes::Bytes;
use tokio::sync::Semaphore;

use super::{
    ApiError, Cle, CompteAuthentifie, Database, absent, image_isolee, rendu::Image, sqlite,
    stockage,
};

pub(super) fn router() -> Router<Arc<Database>> {
    Router::new()
        .route("/v1/messages/{id}/remote-images/{numero}", post(servir))
        .layer(Extension(Arc::new(Relais {
            places: Semaphore::new(12),
            cache: Mutex::default(),
        })))
}

#[derive(Clone)]
struct Photo {
    mime: &'static str,
    octets: Bytes,
}

struct Copie {
    compte: i64,
    url: String,
    echeance: Instant,
    photo: Photo,
}

struct Relais {
    places: Semaphore,
    // Au plus 24 images de 2 Mio. Aucune URL écrite sur disque ou dans les traces.
    cache: Mutex<VecDeque<Copie>>,
}

impl Relais {
    fn trouver(&self, compte: i64, url: &str, instant: Instant) -> Option<Photo> {
        let mut cache = self.cache.lock().ok()?;
        cache.retain(|c| instant < c.echeance);
        cache
            .iter()
            .find(|c| c.compte == compte && c.url == url)
            .map(|c| c.photo.clone())
    }

    fn garder(&self, compte: i64, url: String, photo: &Photo, duree: Duration) {
        if let Ok(mut cache) = self.cache.lock() {
            cache.push_front(Copie {
                compte,
                url,
                echeance: Instant::now() + duree,
                photo: photo.clone(),
            });
            cache.truncate(24);
        }
    }

    async fn lire(&self, compte: i64, url: String) -> Option<Photo> {
        if let Some(photo) = self.trouver(compte, &url, Instant::now()) {
            return Some(photo);
        }
        let _place = self.places.try_acquire().ok()?;
        let (photo, duree) = tokio::time::timeout(Duration::from_secs(8), transport::charger(&url))
            .await
            .ok()??;
        if let Some(duree) = duree {
            self.garder(compte, url, &photo, duree);
        }
        Some(photo)
    }
}

async fn servir(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Extension(relais): Extension<Arc<Relais>>,
    Path((id, numero)): Path<(String, usize)>,
    Json(()): Json<()>,
) -> Result<Response, ApiError> {
    let cle = Cle::lire(&id).ok_or_else(absent)?;
    let compte = compte.account_id;
    let url = sqlite(db, move |db| {
        let contenu = stockage::cible(db, compte, cle)?.and_then(|c| c.contenu);
        Ok(match contenu.as_ref().and_then(|c| c.images.get(numero)) {
            Some(Image::Distante { url }) => Some(url.clone()),
            _ => None,
        })
    })
    .await?
    .ok_or_else(absent)?;
    let photo = relais.lire(compte, url).await.ok_or_else(absent)?;
    Ok(image_isolee(photo.mime, photo.octets))
}
