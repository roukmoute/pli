//! Étiquette d’origine d’une boîte dans la réception commune.
use super::*;
use axum::extract::Path;
use rusqlite::params;
use serde::Serialize;

#[derive(Deserialize, Serialize)]
pub(crate) struct Etiquette {
    pub nom: String,
    pub couleur: u8,
}

fn invalide() -> ApiError {
    api_error(
        StatusCode::BAD_REQUEST,
        "etiquette_invalide",
        "Choisissez un nom de 1 à 32 caractères et une couleur de la palette.",
    )
}

pub(super) async fn enregistrer(
    State(s): State<Arc<Sessions>>,
    headers: HeaderMap,
    Path(id): Path<i64>,
    input: Result<Json<Etiquette>, JsonRejection>,
) -> Result<Json<Etiquette>, ApiError> {
    let token = cookie_token(&headers).ok_or_else(expired)?;
    let Json(mut etiquette) = input.map_err(|_| invalide())?;
    etiquette.nom = etiquette.nom.trim().to_owned();
    if !(1..=32).contains(&etiquette.nom.chars().count())
        || etiquette.nom.chars().any(char::is_control)
        || etiquette.couleur > 5
    {
        return Err(invalide());
    }
    database(&s.db, move |db| {
        let changements = db.writer()?.execute(
            "INSERT INTO mailbox_labels(account_id,name,color)
             SELECT id,?3,?4 FROM session_mailboxes WHERE token_hash=?1 AND id=?2 AND manage
             ON CONFLICT(account_id) DO UPDATE SET name=excluded.name,color=excluded.color",
            params![token.hash().as_ref(), id, etiquette.nom, etiquette.couleur],
        )?;
        Ok((changements != 0).then_some(Json(etiquette)))
    })
    .await?
    .ok_or_else(gestion::interdit)
}
