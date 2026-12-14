//! Brouillons de rédaction : enregistrement par version attendue, lecture et abandon.

mod conflits;
pub(crate) mod envoi;
mod lettre;
mod pieces;
mod reponse;
mod stockage;

use std::sync::Arc;

use axum::{
    Extension, Json, Router,
    body::Bytes,
    extract::{
        MatchedPath, Path, State,
        rejection::{BytesRejection, JsonRejection},
    },
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use percent_encoding::percent_decode_str;
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::{
    db::Database,
    http::{ApiError, api_error},
    identites::Format,
    lecture::{Cle, assainir_redaction, situer, sqlite},
    mes_fichiers::{
        self,
        quota::{self, Quota},
    },
    operations::identifiant,
    session::CompteAuthentifie,
    sync::Lecteur,
};
pub(crate) use lettre::EN_TETE;
pub(crate) use pieces::{Copie, Limite, copier};
use pieces::{Morceau, Reception};
use reponse::Genre;
pub(crate) use stockage::{Attente, comptes_en_attente, conclure, prochain};
use stockage::{Brouillon, Demande, Obstacle, Resume};

pub(crate) fn router(lecteur: Lecteur, limite: Limite, quota: Quota) -> Router<Arc<Database>> {
    Router::new()
        .merge(envoi::router(limite))
        .route("/v1/drafts", get(lister))
        .route(
            "/v1/drafts/{id}",
            get(lire).put(enregistrer).delete(abandonner),
        )
        .route("/v1/messages/{id}/reply", post(preparer))
        .route("/v1/messages/{id}/reply-all", post(preparer))
        .route("/v1/messages/{id}/forward", post(preparer))
        .route("/v1/messages/{id}/forward-eml", post(preparer))
        .route("/v1/drafts/{id}/attachments", post(joindre))
        .route("/v1/drafts/{id}/attachments/copy", post(joindre_copie))
        .route(
            "/v1/drafts/{id}/attachments/{piece}",
            get(relire).delete(retirer),
        )
        .layer(Extension(lecteur))
        .layer(Extension(limite))
        .layer(Extension(quota))
}

fn invalide(statut: StatusCode) -> ApiError {
    api_error(statut, "brouillon_invalide", "Brouillon invalide.")
}

// Statut, code et message d’un refus propre aux brouillons.
type Refus = (StatusCode, &'static str, &'static str);
const INTROUVABLE: Refus = (
    StatusCode::NOT_FOUND,
    "brouillon_introuvable",
    "Ce brouillon est introuvable.",
);
const PERIME: Refus = (
    StatusCode::CONFLICT,
    "brouillon_perime",
    "Ce brouillon a changé depuis sa dernière lecture.",
);
const IDENTITE: Refus = (
    StatusCode::UNPROCESSABLE_ENTITY,
    "identite_invalide",
    "Cette identité d’envoi n’appartient pas à la boîte.",
);

const ABSENTE: Refus = (
    StatusCode::NOT_FOUND,
    "courrier_introuvable",
    "Ce courrier est introuvable.",
);
const INJOIGNABLE: Refus = (
    StatusCode::SERVICE_UNAVAILABLE,
    "messagerie_indisponible",
    "La messagerie n’a pas rendu ce courrier.",
);
const PIECE_INTROUVABLE: Refus = (
    StatusCode::NOT_FOUND,
    "piece_introuvable",
    "Cette pièce jointe est introuvable.",
);
const OCCUPE: Refus = (
    StatusCode::CONFLICT,
    "brouillon_existant",
    "Un autre brouillon porte déjà cet identifiant.",
);

fn refus((statut, code, message): Refus) -> ApiError {
    api_error(statut, code, message)
}

// Une ligne d’en-tête : bornée, sans retour à la ligne ni autre caractère de commande.
fn ligne(texte: &str, longueur: usize) -> bool {
    texte.chars().count() <= longueur && !texte.contains(char::is_control)
}

fn valide(demande: &Demande) -> bool {
    let contact = |contact: &stockage::Contact| {
        ligne(&contact.address, 320) && contact.name.as_deref().is_none_or(|nom| ligne(nom, 200))
    };
    demande.destinataires.tous().all(contact) && ligne(&demande.objet, 998)
}

#[derive(Serialize)]
struct Liste {
    brouillons: Vec<Resume>,
}

async fn lister(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
) -> Result<Json<Liste>, ApiError> {
    let brouillons = sqlite(db, move |db| {
        stockage::lister(&*db.reader()?, compte.account_id)
    })
    .await?;
    Ok(Json(Liste { brouillons }))
}

async fn lire(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Path(id): Path<String>,
) -> Result<Json<Brouillon>, ApiError> {
    sqlite(db, move |db| {
        stockage::lire(&*db.reader()?, compte.account_id, &id)
    })
    .await?
    .map(Json)
    .ok_or_else(|| refus(INTROUVABLE))
}

async fn enregistrer(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Extension(lecteur): Extension<Lecteur>,
    Path(id): Path<String>,
    entree: Result<Json<Demande>, JsonRejection>,
) -> Result<Json<Brouillon>, ApiError> {
    let Json(mut demande) = entree.map_err(|e| invalide(e.status()))?;
    if !identifiant(&id) || !valide(&demande) || !demande.conflit_valide(&id) {
        return Err(invalide(StatusCode::BAD_REQUEST));
    }
    let compte = compte.account_id;
    let issue = sqlite(db, move |db| {
        // Un brouillon en texte n’a pas de corps HTML.
        demande.html = match demande.format {
            Format::Html => assainir_redaction(&demande.html),
            Format::Texte => String::new(),
        };
        stockage::enregistrer(db, compte, &id, &demande)
    })
    .await?;
    let brouillon = issue.map_err(|obstacle| {
        refus(match obstacle {
            Obstacle::Perime => PERIME,
            Obstacle::Introuvable => INTROUVABLE,
            Obstacle::Identite => IDENTITE,
        })
    })?;
    // La réponse part sans attendre la messagerie.
    lecteur.appliquer(compte);
    Ok(Json(brouillon))
}

async fn abandonner(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Extension(lecteur): Extension<Lecteur>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let compte = compte.account_id;
    if !sqlite(db, move |db| stockage::abandonner(db, compte, &id)).await? {
        return Err(refus(INTROUVABLE));
    }
    lecteur.appliquer(compte);
    Ok(StatusCode::NO_CONTENT)
}

/// Identifiant que le navigateur donne au brouillon à créer.
#[derive(Deserialize)]
struct Creation {
    id: String,
}

// Crée le brouillon d’une réponse, d’une réponse à tous ou d’un transfert. La lettre
// d’origine est relue dans la messagerie : ses en-têtes disent à qui répondre.
async fn preparer(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Extension(lecteur): Extension<Lecteur>,
    Extension(limite): Extension<Limite>,
    route: MatchedPath,
    Path(message): Path<String>,
    entree: Result<Json<Creation>, JsonRejection>,
) -> Result<Json<Brouillon>, ApiError> {
    let Json(Creation { id }) = entree.map_err(|e| invalide(e.status()))?;
    // La fin de la route nomme le geste : `reply`, `reply-all` ou `forward`.
    let action = route.as_str().rsplit('/').next().unwrap_or_default();
    let (Some(genre), true) = (Genre::lire(action), identifiant(&id)) else {
        return Err(invalide(StatusCode::BAD_REQUEST));
    };
    let action = action.to_owned();
    let compte = compte.account_id;
    let cle = Cle::lire(&message).ok_or_else(|| refus(ABSENTE))?;
    let lieu = sqlite(db.clone(), move |db| {
        Ok(situer(&*db.reader()?, compte, cle)?)
    })
    .await?
    .ok_or_else(|| refus(ABSENTE))?;
    let source = if genre == Genre::Original {
        let (taille, corps) = lecteur
            .original(compte, cle, &lieu.chemin)
            .await
            .map_err(|_| refus(INJOIGNABLE))?
            .ok_or_else(|| refus(ABSENTE))?;
        if u64::from(taille) > limite.0 {
            return Err(refus((
                StatusCode::PAYLOAD_TOO_LARGE,
                "piece_trop_grosse",
                "Le message dépasse la taille autorisée pour une pièce jointe.",
            )));
        }
        axum::body::to_bytes(corps, taille as usize)
            .await
            .map_err(|_| refus(INJOIGNABLE))?
    } else {
        lecteur
            .contenu(compte, cle, &lieu.chemin)
            .await
            .map_err(|_| refus(INJOIGNABLE))?
            .ok_or_else(|| refus(ABSENTE))?
            .into()
    };
    let brouillon = sqlite(db, move |db| {
        stockage::preparer(
            db,
            compte,
            &id,
            (genre, &action),
            (&message, &lieu),
            &source,
        )
    })
    .await?
    .ok_or_else(|| refus(OCCUPE))?;
    lecteur.appliquer(compte);
    Ok(Json(brouillon))
}

fn piece_invalide(statut: StatusCode) -> Response {
    api_error(statut, "piece_invalide", "Pièce jointe invalide.").into_response()
}

// Lit dans les en-têtes ce que le navigateur déclare du morceau qu’il envoie. Le nom
// du fichier y est encodé en pourcentages.
fn morceau(entetes: &HeaderMap, octets: Bytes) -> Option<Morceau> {
    let texte = |nom: &str| entetes.get(nom)?.to_str().ok();
    let morceau = Morceau {
        piece: texte("x-pli-piece")?.to_owned(),
        nom: percent_decode_str(texte("x-pli-nom")?)
            .decode_utf8()
            .ok()?
            .into_owned(),
        media: texte("content-type")?.to_owned(),
        taille: texte("x-pli-taille")?.parse().ok()?,
        position: texte("x-pli-position")?.parse().ok()?,
        octets,
    };
    let valide = identifiant(&morceau.piece)
        && !morceau.nom.is_empty()
        && ligne(&morceau.nom, 255)
        && ligne(&morceau.media, 127)
        && morceau.media.contains('/');
    valide.then_some(morceau)
}

// Reçoit un morceau de pièce jointe. La réponse dit ce que la pièce a reçu : c’est de
// là que le navigateur poursuit, ou reprend après une coupure.
async fn joindre(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Extension(limite): Extension<Limite>,
    Extension(quota): Extension<Quota>,
    Path(brouillon): Path<String>,
    entetes: HeaderMap,
    corps: Result<Bytes, BytesRejection>,
) -> Response {
    let octets = match corps {
        Ok(octets) => octets,
        Err(refus) => return piece_invalide(refus.status()),
    };
    let Some(morceau) = morceau(&entetes, octets) else {
        return piece_invalide(StatusCode::BAD_REQUEST);
    };
    let compte = compte.account_id;
    let taille = morceau.taille;
    let reception = sqlite(db, move |db| {
        pieces::recevoir(db, compte, &brouillon, &morceau, limite, quota)
    })
    .await;
    match reception {
        Err(panne) => panne.into_response(),
        Ok(Reception::Recue(piece)) => Json(piece).into_response(),
        Ok(Reception::Decalee(piece)) => (
            StatusCode::CONFLICT,
            Json(json!({
                "code": "position_inattendue",
                "message": "Ce morceau ne suit pas ce que la pièce a déjà reçu.",
                "piece": piece,
            })),
        )
            .into_response(),
        Ok(Reception::TropGrosse) => trop_grosse(limite),
        Ok(Reception::Pleine(espace)) => quota::refus(espace, taille),
        Ok(Reception::Debordee) => piece_invalide(StatusCode::BAD_REQUEST),
        Ok(Reception::Introuvable) => refus(INTROUVABLE).into_response(),
    }
}

fn trop_grosse(limite: Limite) -> Response {
    (
        StatusCode::PAYLOAD_TOO_LARGE,
        Json(json!({
            "code": "piece_trop_grosse",
            "message": "Ce fichier dépasse la taille autorisée.",
            "taille_max": limite.0,
        })),
    )
        .into_response()
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CopieDemandee {
    /// Identifiant de la nouvelle pièce, choisi par le navigateur.
    piece: String,
    /// Fichier de « Mes fichiers » à copier.
    fichier: String,
}

/// La réponse à une copie jointe au brouillon : la pièce créée, ou la raison du refus.
pub(crate) fn repondre_copie(copie: Copie, limite: Limite) -> Response {
    match copie {
        Copie::Faite(piece) => (StatusCode::CREATED, Json(piece)).into_response(),
        Copie::TropGrosse => trop_grosse(limite),
        Copie::Pleine(espace, taille) => quota::refus(espace, taille),
        Copie::Introuvable => refus(INTROUVABLE).into_response(),
    }
}

// Joint au brouillon une copie figée d’un fichier de « Mes fichiers ».
async fn joindre_copie(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Extension(limite): Extension<Limite>,
    Extension(quota): Extension<Quota>,
    Path(brouillon): Path<String>,
    demande: Result<Json<CopieDemandee>, JsonRejection>,
) -> Response {
    let Ok(Json(demande)) = demande else {
        return piece_invalide(StatusCode::BAD_REQUEST);
    };
    if !identifiant(&demande.piece) {
        return piece_invalide(StatusCode::BAD_REQUEST);
    }
    let compte = compte.account_id;
    let issue = sqlite(db, move |db| {
        let source = mes_fichiers::stockage::fichier(&*db.reader()?, compte, &demande.fichier)?;
        source
            .map(|source| {
                pieces::copier(
                    db,
                    compte,
                    &brouillon,
                    &demande.piece,
                    &source,
                    limite,
                    quota,
                )
            })
            .transpose()
    })
    .await;
    match issue {
        Ok(Some(copie)) => repondre_copie(copie, limite),
        Ok(None) => api_error(
            StatusCode::NOT_FOUND,
            "fichier_introuvable",
            "Ce fichier est introuvable.",
        )
        .into_response(),
        Err(panne) => panne.into_response(),
    }
}

/// Octets d’une pièce complète, servis sans rendu possible : le navigateur les relit pour
/// signer ou chiffrer la lettre qui les porte.
async fn relire(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Path((brouillon, piece)): Path<(String, String)>,
) -> Result<Response, ApiError> {
    let compte = compte.account_id;
    let octets = sqlite(db, move |db| pieces::octets(db, compte, &brouillon, &piece))
        .await?
        .ok_or_else(|| refus(PIECE_INTROUVABLE))?;
    Ok((
        [
            (header::CONTENT_TYPE, "application/octet-stream"),
            (header::CONTENT_DISPOSITION, "attachment"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (
                header::CONTENT_SECURITY_POLICY,
                "default-src 'none'; sandbox",
            ),
        ],
        octets,
    )
        .into_response())
}

async fn retirer(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Path((brouillon, piece)): Path<(String, String)>,
) -> Result<StatusCode, ApiError> {
    let compte = compte.account_id;
    if !sqlite(db, move |db| {
        pieces::retirer(db, compte, &brouillon, &piece)
    })
    .await?
    {
        return Err(refus(PIECE_INTROUVABLE));
    }
    Ok(StatusCode::NO_CONTENT)
}
