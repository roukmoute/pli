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
    let saisie = input.ok().map(|Json(e)| e);
    database(&s.db, move |db| {
        let mut ecriture = db.writer()?;
        let tx = ecriture.transaction()?;
        // Une session expirée ne présente aucune boîte dans cette vue.
        let droit: Option<bool> = tx.query_row(
            "SELECT max(id=?2 AND manage) FROM session_mailboxes WHERE token_hash=?1",
            params![token.hash().as_ref(), id],
            |r| r.get(0),
        )?;
        match droit {
            None => return Ok(Err(expired())),
            Some(false) => return Ok(Err(gestion::interdit())),
            Some(true) => (),
        }
        let Some(mut etiquette) = saisie else {
            return Ok(Err(invalide()));
        };
        etiquette.nom = etiquette.nom.trim().to_owned();
        if !(1..=32).contains(&etiquette.nom.chars().count())
            || etiquette.nom.chars().any(char::is_control)
            || etiquette.couleur > 5
        {
            return Ok(Err(invalide()));
        }
        tx.execute(
            "INSERT INTO mailbox_labels(account_id,name,color) VALUES(?1,?2,?3)
             ON CONFLICT(account_id) DO UPDATE SET name=excluded.name,color=excluded.color",
            params![id, etiquette.nom, etiquette.couleur],
        )?;
        tx.commit()?;
        Ok(Ok(Json(etiquette)))
    })
    .await?
}
