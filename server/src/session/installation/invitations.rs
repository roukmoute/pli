use super::*;
use axum::routing::get;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

pub(super) fn routes() -> Router<Arc<Database>> {
    Router::new().route("/v1/invitations", get(lister).post(inviter).delete(retirer))
}

fn responsable(db: &Connection, token: &Token) -> rusqlite::Result<Option<i64>> {
    db.query_row(
        "SELECT owner_id FROM installation JOIN session_mailboxes ON user_id=owner_id
        WHERE token_hash=?1 AND manage LIMIT 1",
        [token.hash().as_ref()],
        |r| r.get(0),
    )
    .optional()
}

/// L’autorisation et l’écriture utilisent la même transaction, y compris si
/// la session de la personne qui invite expire pendant la requête.
async fn gerer<T: Send + 'static>(
    db: Arc<Database>,
    headers: HeaderMap,
    action: impl FnOnce(&Connection, i64) -> Result<T, Error> + Send + 'static,
) -> Result<T, ApiError> {
    let token = cookie_token(&headers).ok_or_else(expired)?;
    database(&db, move |db| {
        let mut writer = db.writer()?;
        let tx = writer.transaction()?;
        let Some(id) = responsable(&tx, &token)? else {
            return Ok(None);
        };
        let resultat = action(&tx, id)?;
        tx.commit()?;
        Ok(Some(resultat))
    })
    .await?
    .ok_or_else(interdit)
}

#[derive(Serialize)]
struct Invitation {
    adresse: String,
    expiration: i64,
}

async fn lister(
    State(db): State<Arc<Database>>,
    headers: HeaderMap,
) -> Result<Json<Vec<Invitation>>, ApiError> {
    gerer(db,headers,|db,id|{
        Ok(Json(db.prepare("SELECT address,expires_at FROM invitations WHERE issuer=?1 AND expires_at>unixepoch() ORDER BY address")?
        .query_map([id], |r| Ok(Invitation{adresse:r.get(0)?, expiration:r.get(1)?}))?
        .collect::<Result<_,_>>()?))
    }).await
}

#[derive(Deserialize)]
struct Destinataire {
    adresse: String,
}

#[derive(Serialize)]
struct Lien {
    invitation: String,
}

async fn inviter(
    State(db): State<Arc<Database>>,
    headers: HeaderMap,
    Json(input): Json<Destinataire>,
) -> Result<Json<Lien>, ApiError> {
    let adresse = boite(&input.adresse)?.address;
    gerer(db, headers, move |db, id| {
        if occupee(db, &adresse)? {
            return Ok(None);
        }
        let token = Token::generate()?;
        db.execute("DELETE FROM invitations WHERE expires_at<=unixepoch()", [])?;
        db.execute(
            "INSERT OR REPLACE INTO invitations(address,token_hash,expires_at,issuer)
            VALUES(?1,?2,unixepoch()+86400,?3)",
            params![adresse, token.hash().as_ref(), id],
        )?;
        Ok(Some(Json(Lien {
            invitation: token.encode(),
        })))
    })
    .await?
    .ok_or_else(deja_inscrite)
}

async fn retirer(
    State(db): State<Arc<Database>>,
    headers: HeaderMap,
    Json(input): Json<Destinataire>,
) -> Result<StatusCode, ApiError> {
    gerer(db, headers, move |db, id| {
        db.execute(
            "DELETE FROM invitations WHERE address=?1 AND issuer=?2",
            params![input.adresse, id],
        )?;
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

pub(super) fn adresse(db: &Connection, token: &Token) -> rusqlite::Result<Option<String>> {
    db.query_row(
        "SELECT address FROM invitations JOIN installation ON issuer=owner_id
        WHERE token_hash=?1 AND expires_at>unixepoch()",
        [token.hash().as_ref()],
        |r| r.get(0),
    )
    .optional()
}
