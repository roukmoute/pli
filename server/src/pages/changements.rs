//! Indices des fils touchés et révisions privées du compte.
use axum::{
    Extension, Json, Router,
    extract::{Query, State},
    http::{HeaderMap, StatusCode, header::CONTENT_TYPE},
    response::{
        IntoResponse, Response,
        sse::{Event, KeepAlive, Sse},
    },
    routing::get,
};
use futures_util::{Stream, stream};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, VecDeque},
    convert::Infallible,
    sync::Arc,
    time::Duration,
};
use tokio::sync::broadcast;

use super::{Counts, Thread, storage};
use crate::{
    Error,
    db::Database,
    http::{ApiError, api_error, unavailable},
    session::{self, CompteAuthentifie},
};

pub(crate) fn router() -> Router<Arc<Database>> {
    Router::new()
        .route("/v1/events", get(events))
        .route("/v1/changes", get(changes))
}
#[derive(Deserialize)]
struct Depuis {
    depuis: i64,
    compte: Option<i64>,
}
#[derive(Deserialize)]
struct Ecoute {
    compte: Option<i64>,
}

fn verifier(compte: i64, attendu: Option<i64>) -> Result<(), ApiError> {
    if attendu.is_some_and(|id| id != compte) {
        return Err(api_error(
            StatusCode::FORBIDDEN,
            "compte_incorrect",
            "Cette session a changé de compte.",
        ));
    }
    Ok(())
}

#[derive(Default, Serialize)]
struct Modifications {
    modifies: Vec<Thread>,
    retires: Vec<String>,
}
#[derive(Serialize)]
struct Changements {
    compte: i64,
    depuis: i64,
    revision: i64,
    revision_tri: i64,
    vues: BTreeMap<String, Modifications>,
    totaux: BTreeMap<String, i64>,
    compteurs: Counts,
    expediteurs_en_attente: i64,
}

fn depuis(db: &mut Connection, compte: i64, debut: i64) -> rusqlite::Result<Option<Changements>> {
    let tx = db.transaction()?;
    let (revision,revision_tri,minimum) = tx.query_row(
        "SELECT revision,screening_revision,coalesce((SELECT min(revision)-1 FROM change_revisions WHERE account_id=?1),revision)
         FROM account_revisions WHERE account_id=?1",[compte],
        |r|Ok((r.get::<_,i64>(0)?,r.get(1)?,r.get::<_,i64>(2)?)))?;
    if !(minimum..=revision).contains(&debut) {
        return Ok(None);
    }
    let mut vues: BTreeMap<String, Modifications> = BTreeMap::new();
    {
        let mut touches=tx.prepare_cached("SELECT DISTINCT scope,item FROM change_items WHERE account_id=?1 AND revision>?2 ORDER BY scope,item")?;
        let mut resume = tx.prepare_cached(&format!("{} AND p.item=?3", storage::SELECT_PAGE))?;
        let lignes = touches.query_map(params![compte, debut], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })?;
        for ligne in lignes {
            let (portee, id) = ligne?;
            let groupe = vues.entry(portee.clone()).or_default();
            // Le catalogue des expéditeurs se relit via sa propre API.
            if portee == "tri" {
                continue;
            }
            match resume
                .query_row(params![compte, portee, id], storage::thread)
                .optional()?
            {
                Some(fil) => groupe.modifies.push(fil),
                None => groupe.retires.push(id),
            }
        }
    }
    let totaux = tx
        .prepare_cached("SELECT scope,total FROM list_counts WHERE account_id=?1")?
        .query_map([compte], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
        })?
        .collect::<rusqlite::Result<BTreeMap<_, _>>>()?;
    let total = |scope: &str| totaux.get(scope).copied().unwrap_or_default();
    let compteurs = Counts {
        reception: total("reception"),
        flux: total("flux"),
        justificatifs: total("justificatifs"),
    };
    let expediteurs_en_attente = total("tri");
    tx.commit()?;
    Ok(Some(Changements {
        compte,
        depuis: debut,
        revision,
        revision_tri,
        vues,
        compteurs,
        expediteurs_en_attente,
        totaux,
    }))
}
async fn changes(
    account: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Extension(diffusion): Extension<crate::diffusion::Reglee>,
    Query(q): Query<Depuis>,
) -> Result<Response, ApiError> {
    verifier(account.account_id, q.compte)?;
    let compte = account.account_id;
    let cache = diffusion
        .as_deref()
        .and_then(crate::diffusion::Diffusion::cache);
    // Essai Redis : la réponse se garde par compte, point de départ et révisions.
    let cle = match cache {
        Some(_) => Some(revision_courante(&db, compte).await?)
            .map(|(revision, tri)| format!("pli:{compte}:changes:{}:{revision}:{tri}", q.depuis)),
        None => None,
    };
    if let (Some(cache), Some(cle)) = (cache, &cle)
        && let Some(gardee) = cache.lire_cache(cle).await
    {
        return Ok(([(CONTENT_TYPE, "application/json")], gardee).into_response());
    }
    let changements = tokio::task::spawn_blocking(move || -> Result<_, Error> {
        Ok(depuis(&mut *db.reader()?, compte, q.depuis)?)
    })
    .await
    .map_err(unavailable)?
    .map_err(unavailable)?
    .ok_or_else(|| {
        api_error(
            StatusCode::GONE,
            "revision_expiree",
            "La vue doit être chargée à nouveau.",
        )
    })?;
    if let Some(cache) = cache {
        let cle = format!(
            "pli:{compte}:changes:{}:{}:{}",
            q.depuis, changements.revision, changements.revision_tri
        );
        let octets = serde_json::to_vec(&changements).map_err(unavailable)?;
        cache.garder(&cle, &octets).await;
        return Ok(([(CONTENT_TYPE, "application/json")], octets).into_response());
    }
    Ok(Json(changements).into_response())
}

async fn revision_courante(db: &Arc<Database>, compte: i64) -> Result<(i64, i64), ApiError> {
    let db = db.clone();
    tokio::task::spawn_blocking(move || -> Result<(i64, i64), Error> {
        Ok(db.reader()?.query_row(
            "SELECT revision, screening_revision FROM account_revisions WHERE account_id=?1",
            [compte],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?)
    })
    .await
    .map_err(unavailable)?
    .map_err(unavailable)
}

#[derive(Serialize)]
struct Annonce {
    compte: i64,
    revision: i64,
    vues: Vec<String>,
}

fn annonces(
    db: &Connection,
    compte: i64,
    depuis: Option<i64>,
) -> rusqlite::Result<VecDeque<Annonce>> {
    let mut liste = VecDeque::new();
    if let Some(depuis) = depuis {
        let mut stmt=db.prepare_cached("SELECT r.revision,i.scope FROM change_revisions r LEFT JOIN change_items i
          ON (i.account_id,i.revision)=(r.account_id,r.revision) WHERE r.account_id=?1 AND r.revision>?2
          GROUP BY r.revision,i.scope ORDER BY r.revision,i.scope")?;
        let mut rows = stmt.query(params![compte, depuis])?;
        while let Some(r) = rows.next()? {
            let revision = r.get(0)?;
            if liste
                .back()
                .is_none_or(|a: &Annonce| a.revision != revision)
            {
                liste.push_back(Annonce {
                    compte,
                    revision,
                    vues: Vec::new(),
                });
            }
            if let Some(scope) = r.get(1)? {
                liste
                    .back_mut()
                    .expect("révision présente")
                    .vues
                    .push(scope);
            }
        }
    } else {
        let revision = db.query_row(
            "SELECT revision FROM account_revisions WHERE account_id=?1",
            [compte],
            |r| r.get(0),
        )?;
        liste.push_back(Annonce {
            compte,
            revision,
            vues: Vec::new(),
        });
    }
    Ok(liste)
}

struct Flux {
    db: Arc<Database>,
    headers: HeaderMap,
    compte: i64,
    signal: broadcast::Receiver<i64>,
    derniere: Option<i64>,
    envoi: VecDeque<Annonce>,
}
impl Flux {
    async fn prochain(&mut self) -> Option<Event> {
        loop {
            if let Some(a) = self.envoi.pop_front() {
                self.derniere = Some(a.revision);
                return Event::default()
                    .event("revision")
                    .id(a.revision.to_string())
                    .json_data(a)
                    .ok();
            }
            if self.derniere.is_some() {
                match tokio::time::timeout(Duration::from_secs(15), self.signal.recv()).await {
                    Ok(Ok(compte)) if compte != self.compte => continue,
                    Ok(Err(broadcast::error::RecvError::Closed)) => return None,
                    _ => {}
                }
            }
            session::contexte_compte(self.db.clone(), &self.headers, Some(self.compte)).await?;
            let db = self.db.clone();
            let compte = self.compte;
            let derniere = self.derniere;
            self.envoi = tokio::task::spawn_blocking(move || -> Result<_, Error> {
                Ok(annonces(&*db.reader()?, compte, derniere)?)
            })
            .await
            .ok()?
            .ok()?;
        }
    }
}
async fn events(
    account: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    headers: HeaderMap,
    Query(q): Query<Ecoute>,
) -> Result<Sse<impl Stream<Item = Result<Event, Infallible>>>, ApiError> {
    verifier(account.account_id, q.compte)?;
    let signal = db.revisions();
    let flux = Flux {
        db,
        headers,
        compte: account.account_id,
        signal,
        derniere: None,
        envoi: VecDeque::new(),
    };
    let stream = stream::unfold(flux, |mut flux| async move {
        let e = flux.prochain().await?;
        Some((Ok(e), flux))
    });
    Ok(Sse::new(stream).keep_alive(KeepAlive::new().interval(Duration::from_secs(15))))
}
