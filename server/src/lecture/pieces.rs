use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};

use super::{original::imap_indisponible, *};

// Le nom passe encodé selon la RFC 6266 : aucun de ses caractères ne sort de la valeur.
fn disposition(nom: Option<&str>) -> String {
    match nom {
        Some(nom) => format!(
            "attachment; filename*=UTF-8''{}",
            utf8_percent_encode(nom, NON_ALPHANUMERIC)
        ),
        None => "attachment".into(),
    }
}

/// Pièce d’une lettre, lue dans la messagerie au fil du téléchargement. Seules
/// les pièces relevées par le rendu de la lettre se téléchargent.
pub(super) async fn piece(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Extension(lecteur): Extension<Lecteur>,
    Path((id, partie)): Path<(String, String)>,
) -> Result<Response, ApiError> {
    let compte = compte.account_id;
    let cle = Cle::lire(&id).ok_or_else(absent)?;
    let (chemin, piece) = sqlite(db, move |db| stockage::piece(db, compte, cle, &partie))
        .await?
        .ok_or_else(absent)?;
    let corps = lecteur
        .partie(compte, cle, &chemin, &piece.partie, piece.encodage.into())
        .await
        .map_err(imap_indisponible)?
        .ok_or_else(absent)?;
    Ok((
        [
            (header::CONTENT_TYPE, piece.servi),
            (
                header::CONTENT_DISPOSITION,
                disposition(piece.nom.as_deref()),
            ),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff".into()),
            (
                header::CONTENT_SECURITY_POLICY,
                "default-src 'none'; sandbox".into(),
            ),
        ],
        corps,
    )
        .into_response())
}
