use super::*;

async fn localiser(db: Arc<Database>, compte: i64, id: &str) -> Result<(Cle, String), ApiError> {
    let cle = Cle::lire(id).ok_or_else(absent)?;
    let chemin = sqlite(db, move |db| {
        Ok(stockage::chemin(&*db.reader()?, compte, cle)?)
    })
    .await?
    .ok_or_else(absent)?;
    Ok((cle, chemin))
}

pub(super) fn imap_indisponible(_: crate::Error) -> ApiError {
    api_error(
        StatusCode::SERVICE_UNAVAILABLE,
        "messagerie_indisponible",
        "La messagerie n’a pas rendu ce courrier.",
    )
}

pub(super) async fn entetes(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Extension(lecteur): Extension<Lecteur>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let compte = compte.account_id;
    let (cle, chemin) = localiser(db, compte, &id).await?;
    let octets = lecteur
        .entetes(compte, cle, &chemin)
        .await
        .map_err(imap_indisponible)?
        .ok_or_else(absent)?;
    Ok((
        [
            (header::CONTENT_TYPE, "text/plain; charset=utf-8"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        octets,
    )
        .into_response())
}

pub(super) async fn eml(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Extension(lecteur): Extension<Lecteur>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let compte = compte.account_id;
    let (cle, chemin) = localiser(db, compte, &id).await?;
    let (taille, corps) = lecteur
        .original(compte, cle, &chemin)
        .await
        .map_err(imap_indisponible)?
        .ok_or_else(absent)?;
    Ok((
        [
            (header::CONTENT_TYPE, "message/rfc822"),
            (
                header::CONTENT_DISPOSITION,
                "attachment; filename=\"message.eml\"",
            ),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (header::CONTENT_LENGTH, &taille.to_string()),
        ],
        corps,
    )
        .into_response())
}
