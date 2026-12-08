use super::*;
use axum::{
    extract::{Path, Query},
    routing::{delete, get, put},
};

pub(super) fn router(sessions: Arc<Sessions>) -> Router<Arc<Database>> {
    Router::new()
        .route("/v1/accounts", get(liste).post(ajouter))
        .route("/v1/accounts/{id}/active", put(choisir))
        .route("/v1/accounts/{id}", delete(retirer))
        .route("/v1/accounts/{id}/etiquette", put(etiquettes::enregistrer))
        .with_state(sessions)
}
pub(crate) fn interdit() -> ApiError {
    api_error(
        StatusCode::FORBIDDEN,
        "compte_incorrect",
        "Cette boîte est inaccessible depuis cette session.",
    )
}
fn requis() -> ApiError {
    api_error(
        StatusCode::BAD_REQUEST,
        "compte_requis",
        "Précisez la boîte concernée.",
    )
}
#[derive(Deserialize)]
struct Portee {
    compte: Option<i64>,
}
pub(super) fn cible(parts: &Parts) -> Result<Option<i64>, ApiError> {
    let query = Query::<Portee>::try_from_uri(&parts.uri)
        .map_err(|_| requis())?
        .compte;
    let mut entetes = parts.headers.get_all("x-pli-compte").iter();
    let header = entetes
        .next()
        .map(|v| {
            v.to_str()
                .ok()
                .and_then(|n| n.parse::<i64>().ok())
                .ok_or_else(requis)
        })
        .transpose()?;
    if entetes.next().is_some() || matches!((query,header),(Some(a),Some(b)) if a!=b) {
        return Err(requis());
    }
    Ok(header.or(query))
}

pub(super) async fn resoudre(
    db: &Arc<Database>,
    headers: &HeaderMap,
    cible: Option<i64>,
    donnees: bool,
) -> Result<CompteAuthentifie, ApiError> {
    let token = cookie_token(headers).ok_or_else(expired)?;
    database(db, move |db| {
        let conn = db.reader()?;
        let Some(compte) = store::current(&conn, &token, cible)? else {
            let valide = cible.is_some() && store::current(&conn, &token, None)?.is_some();
            return Ok(Err(if valide { interdit() } else { expired() }));
        };
        if donnees && cible.is_none() {
            let ambigu: bool = conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM session_mailboxes WHERE token_hash=?1 LIMIT 1 OFFSET 1)",
                [token.hash().as_ref()],
                |r| r.get(0),
            )?;
            if ambigu { return Ok(Err(requis())); }
        }
        Ok(Ok(compte))
    }).await?
}

pub(super) async fn session(
    State(db): State<Arc<Database>>,
    request: axum::extract::Request,
) -> Result<Response, ApiError> {
    let (parts, _) = request.into_parts();
    Ok(current(resoudre(&db, &parts.headers, cible(&parts)?, false).await?).await)
}

async fn liste(
    State(s): State<Arc<Sessions>>,
    headers: HeaderMap,
) -> Result<Json<comptes::Liste>, ApiError> {
    let token = cookie_token(&headers).ok_or_else(expired)?;
    database(&s.db, move |db| Ok(comptes::liste(&*db.reader()?, &token)?))
        .await?
        .map(Json)
        .ok_or_else(expired)
}

async fn selection(s: &Sessions, headers: &HeaderMap, id: i64) -> Result<Response, ApiError> {
    let token = cookie_token(headers).ok_or_else(expired)?;
    let compte = database(&s.db, move |db| {
        Ok(comptes::choisir(&mut *db.writer()?, &token, id)?)
    })
    .await?
    .ok_or_else(interdit)?;
    Ok(current(compte).await)
}
async fn choisir(
    State(s): State<Arc<Sessions>>,
    headers: HeaderMap,
    Path(id): Path<i64>,
) -> Result<Response, ApiError> {
    selection(&s, &headers, id).await
}

async fn ajouter(
    State(s): State<Arc<Sessions>>,
    headers: HeaderMap,
    input: Result<Json<Credentials>, JsonRejection>,
) -> Result<Response, ApiError> {
    let token = cookie_token(&headers).ok_or_else(expired)?;
    let gerant = database(&s.db, move |db| {
        Ok(comptes::proprietaire(&*db.reader()?, &token)?.map(|_| token))
    })
    .await?
    .ok_or_else(interdit)?;
    let Json(input) = input.map_err(|_| invalid())?;
    let (id, _) = identifier(&s, input, Some(gerant)).await?;
    selection(&s, &headers, id).await
}
async fn retirer(
    State(s): State<Arc<Sessions>>,
    headers: HeaderMap,
    Path(id): Path<i64>,
) -> Result<Response, ApiError> {
    let token = cookie_token(&headers).ok_or_else(expired)?;
    let resultat = database(&s.db, move |db| {
        Ok(comptes::retirer(&mut *db.writer()?, &token, id)?)
    })
    .await?;
    let comptes::Retrait::Termine(suivant) = resultat else {
        return Err(interdit());
    };
    s.sync.retirer(id).map_err(|_| unavailable())?;
    let db = s.db.clone();
    tokio::task::spawn_blocking(move || comptes::reprendre_purge(&db))
        .await
        .map_err(|_| unavailable())?;
    match suivant {
        Some(compte) => Ok(current(compte).await),
        None => Ok((StatusCode::NO_CONTENT, [(SET_COOKIE, cookie("", Some(0)))]).into_response()),
    }
}
