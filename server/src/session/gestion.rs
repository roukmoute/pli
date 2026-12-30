use super::*;
use axum::{
    extract::{Path, Query},
    routing::{delete, get, put},
};

pub(super) fn router(sessions: Arc<Sessions>) -> Router<Arc<Database>> {
    Router::new()
        .route("/v1/accounts", get(liste).post(ajouter))
        .route("/v1/accounts/verification", post(verifier))
        .route("/v1/accounts/{id}/active", put(choisir))
        .route("/v1/accounts/{id}", delete(retirer))
        .route("/v1/accounts/{id}/etiquette", put(etiquettes::enregistrer))
        .route("/v1/accounts/{id}/secret", put(reconnecter))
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
        Ok(Ok(if donnees { compte } else { compte.avec_bienvenue(&conn)? }))
    }).await?
}

pub(super) async fn session(
    State(db): State<Arc<Database>>,
    request: axum::extract::Request,
) -> Result<Response, ApiError> {
    let (parts, _) = request.into_parts();
    // Un ancien cookie peut survivre à la réinstallation. Vérifier la base
    // seulement si la session manque évite une requête sur les sessions actives.
    let mut compte = match resoudre(&db, &parts.headers, cible(&parts)?, false).await {
        Err((StatusCode::UNAUTHORIZED, _))
            if database(&db, |db| Ok(installation::neuve(&*db.reader()?)?)).await? =>
        {
            return Err(api_error(
                StatusCode::UNAUTHORIZED,
                "installation_requise",
                "Bienvenue dans Pli.",
            ));
        }
        resultat => resultat?,
    };
    let token = cookie_token(&parts.headers).ok_or_else(expired)?;
    let actif = parts
        .headers
        .get("x-pli-activite")
        .is_some_and(|v| v == "1");
    let id = compte.account_id;
    let (a_reconnecter, prolongation) = database(&db, move |db| {
        let prolongation = if actif {
            store::prolonger(db, &token, id)?
                .map(|(fin, duree)| (fin, duree.map(|ttl| cookie(&token.encode(), Some(ttl)))))
        } else {
            None
        };
        Ok((store::a_reconnecter(&*db.reader()?, &token)?, prolongation))
    })
    .await?;
    compte.a_reconnecter = a_reconnecter;
    if let Some((fin, entete)) = prolongation {
        compte.expires_at = fin;
        if let Some(valeur) = entete {
            return Ok(([(SET_COOKIE, valeur)], current(compte).await).into_response());
        }
    }
    Ok(current(compte).await)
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

async fn gerant(s: &Sessions, headers: &HeaderMap) -> Result<Token, ApiError> {
    let token = cookie_token(headers).ok_or_else(expired)?;
    database(&s.db, move |db| {
        Ok(comptes::proprietaire(&*db.reader()?, &token)?.map(|_| token))
    })
    .await?
    .ok_or_else(interdit)
}

#[derive(serde::Serialize)]
struct AdresseVerifiee {
    adresse: String,
}

/// Aucun droit de rattachement ne survit à la vérification. La confirmation
/// contrôle à nouveau le profil, le secret et les droits de la session.
async fn verifier(
    State(s): State<Arc<Sessions>>,
    headers: HeaderMap,
    input: Result<Json<Credentials>, JsonRejection>,
) -> Result<Json<AdresseVerifiee>, ApiError> {
    gerant(&s, &headers).await?;
    // Un refus de la nouvelle boîte ne doit pas déconnecter la boîte ouverte.
    let refus = |erreur: ApiError| match erreur {
        (StatusCode::UNAUTHORIZED, corps) => (StatusCode::UNPROCESSABLE_ENTITY, corps),
        autre => autre,
    };
    let Json(input) = input.map_err(|_| refus(invalid()))?;
    let (boite, _, mut imap) = verifier_acces(&s, &input.address, &input.password)
        .await
        .map_err(refus)?;
    let _ = tokio::time::timeout(std::time::Duration::from_secs(1), imap.logout()).await;
    Ok(Json(AdresseVerifiee {
        adresse: boite.address,
    }))
}

async fn ajouter(
    State(s): State<Arc<Sessions>>,
    headers: HeaderMap,
    input: Result<Json<Credentials>, JsonRejection>,
) -> Result<Response, ApiError> {
    let gerant = gerant(&s, &headers).await?;
    let Json(input) = input.map_err(|_| invalid())?;
    let (id, _) = identifier(&s, &input.address, input.password, Some(gerant)).await?;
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

#[derive(Deserialize)]
struct NouveauSecret {
    password: String,
}

/// Prouve de nouveau le secret d’une boîte de la session, sans changer la boîte active :
/// la boîte n’est plus à reconnecter et sa synchronisation reprend.
async fn reconnecter(
    State(s): State<Arc<Sessions>>,
    headers: HeaderMap,
    Path(id): Path<i64>,
    input: Result<Json<NouveauSecret>, JsonRejection>,
) -> Result<StatusCode, ApiError> {
    let token = cookie_token(&headers).ok_or_else(expired)?;
    let Json(NouveauSecret { password }) = input.map_err(|_| invalid())?;
    let (adresse, gerant) = database(&s.db, move |db| {
        let conn = db.reader()?;
        let adresse: Option<String> = rusqlite::OptionalExtension::optional(conn.query_row(
            "SELECT address FROM session_mailboxes WHERE token_hash=?1 AND id=?2",
            rusqlite::params![token.hash().as_ref(), id],
            |r| r.get(0),
        ))?;
        let gerant = comptes::proprietaire(&conn, &token)?.map(|_| token);
        Ok((adresse, gerant))
    })
    .await?;
    let address = adresse.ok_or_else(interdit)?;
    let (prouvee, _) = identifier(&s, &address, password, gerant).await?;
    if prouvee != id {
        return Err(interdit());
    }
    Ok(StatusCode::NO_CONTENT)
}
