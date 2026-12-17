//! Du brouillon à un reçu d’envoi consultable par son seul compte.

mod contenu;
mod file;
mod issue;
mod pgp;
#[cfg(test)]
mod tests;
mod traitement;
pub(crate) use issue::{Echec, Etape, Issue, Reponse};
pub(crate) use traitement::{
    Travail, classer, conclure, copies_a_reprendre, differer, donnees_envoyees, prochain,
    prochaine_echeance, reprendre, reserver_copie, reserver_verification, retrouve, tentative,
};

use crate::{
    db::Database,
    http::{ApiError, api_error},
    lecture::sqlite,
    operations::identifiant,
    session::CompteAuthentifie,
    sync::Lecteur,
};
use axum::{
    Extension, Json, Router,
    extract::{DefaultBodyLimit, Path, State, rejection::JsonRejection},
    http::StatusCode,
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use std::sync::Arc;

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Demande {
    operation: String,
    version_attendue: u32,
    #[serde(default)]
    confirmer_sans_objet: bool,
    /// Une fois la lettre acceptée, le fil auquel elle répond quitte « Répondre plus tard ».
    #[serde(default)]
    sortir_de_la_pile: bool,
    /// Heure Unix, en UTC, de la soumission programmée. Absente : envoi immédiat.
    #[serde(default)]
    echeance: Option<i64>,
    /// Fuseau IANA dans lequel l’échéance a été choisie, gardé pour l’afficher.
    #[serde(default)]
    fuseau: Option<String>,
    /// Heure Unix à laquelle le fil remonte sans réponse, comme le « Bubble Up » de HEY.
    #[serde(default)]
    remonter_le: Option<i64>,
    /// Entité PGP/MIME, signée ou chiffrée par le navigateur, pièces comprises. Elle
    /// remplace le corps et les pièces que le serveur aurait tirés du brouillon.
    #[serde(default)]
    corps_pgp: Option<String>,
}

impl Demande {
    /// Une échéance vient avec son fuseau, un nom IANA comme `Europe/Paris`.
    fn programmation_lisible(&self) -> bool {
        match (&self.echeance, &self.fuseau) {
            (None, None) => true,
            (Some(_), Some(fuseau)) => crate::horloge::fuseau_lisible(fuseau),
            _ => false,
        }
    }
}

#[derive(Debug, Serialize)]
pub(crate) struct Recu {
    pub id: String,
    pub etat: String,
    /// Réponse du relais à chaque destinataire, une fois la tentative faite.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub destinataires: Vec<Reponse>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub echec: Option<String>,
    /// Heure Unix du prochain essai d’un envoi ajourné.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prochain_essai: Option<i64>,
    /// Heure Unix de la soumission d’un envoi programmé ou encore annulable.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub echeance: Option<i64>,
    /// Fuseau choisi pour un envoi programmé.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fuseau: Option<String>,
}

/// Ligne de la liste des envois.
#[derive(Debug, Serialize)]
pub(crate) struct Envoi {
    #[serde(flatten)]
    pub recu: Recu,
    pub objet: String,
    pub date: i64,
    /// Brouillon envoyé, que « Modifier » rouvre une fois l’envoi annulé.
    pub brouillon: String,
    /// Destinataires prévus, tant que le relais ne les a pas tous classés.
    pub adresses: Vec<String>,
}

#[derive(Debug, PartialEq)]
enum Obstacle {
    Absent,
    Identite,
    Destinataires,
    Objet,
    Pieces,
    Version,
    Occupe,
    Cle,
    Echeance,
    CorpsPgp,
}

impl Obstacle {
    fn reponse(&self) -> ApiError {
        use StatusCode as S;
        let (statut, code, message) = match self {
            Self::Absent => (
                S::NOT_FOUND,
                "brouillon_introuvable",
                "Ce brouillon est introuvable.",
            ),
            Self::Identite => (
                S::UNPROCESSABLE_ENTITY,
                "identite_invalide",
                "L’identité d’envoi ne correspond pas au compte.",
            ),
            Self::Destinataires => (
                S::UNPROCESSABLE_ENTITY,
                "destinataires_invalides",
                "Indiquez au moins un destinataire et vérifiez chaque adresse.",
            ),
            Self::Objet => (
                S::UNPROCESSABLE_ENTITY,
                "objet_vide",
                "Envoyer ce message sans objet ?",
            ),
            Self::Pieces => (
                S::UNPROCESSABLE_ENTITY,
                "pieces_indisponibles",
                "Une pièce jointe est incomplète ou indisponible.",
            ),
            Self::Version => (
                S::CONFLICT,
                "version_envoi_perimee",
                "Le brouillon a changé. Relisez-le avant l’envoi.",
            ),
            Self::Occupe => (
                S::CONFLICT,
                "envoi_en_cours",
                "Un envoi est déjà en cours pour ce brouillon.",
            ),
            Self::Cle => (
                S::CONFLICT,
                "operation_utilisee",
                "Cette opération désigne déjà un autre envoi.",
            ),
            Self::Echeance => (
                S::UNPROCESSABLE_ENTITY,
                "echeance_invalide",
                "Choisissez une échéance à venir, dans moins d’un an.",
            ),
            Self::CorpsPgp => (
                S::UNPROCESSABLE_ENTITY,
                "corps_pgp_invalide",
                "Le message signé ou chiffré est mal formé.",
            ),
        };
        api_error(statut, code, message)
    }
}

/// La demande d’envoi d’une lettre chiffrée porte la lettre entière : sa limite suit celle
/// des pièces, base64 et chiffrement compris.
pub(super) fn router(limite: super::Limite) -> Router<Arc<Database>> {
    let corps = usize::try_from(limite.0.saturating_mul(2)).unwrap_or(usize::MAX);
    Router::new()
        .route(
            "/v1/drafts/{id}/send",
            post(envoyer).layer(DefaultBodyLimit::max(corps)),
        )
        .route("/v1/sends", get(liste))
        .route("/v1/sends/{id}", get(lire))
        .route("/v1/sends/{id}/{decision}", post(decider))
}

const ENVOI_INTROUVABLE: super::Refus = (
    StatusCode::NOT_FOUND,
    "envoi_introuvable",
    "Cet envoi est introuvable.",
);

#[derive(Serialize)]
struct Liste {
    envois: Vec<Envoi>,
}

async fn liste(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
) -> Result<Json<Liste>, ApiError> {
    let envois = sqlite(db, move |db| {
        Ok(file::liste(&*db.reader()?, compte.account_id)?)
    })
    .await?;
    Ok(Json(Liste { envois }))
}

const ANNULATION_IMPOSSIBLE: super::Refus = (
    StatusCode::CONFLICT,
    "annulation_impossible",
    "Cet envoi est déjà parti ou n’attend plus sa soumission.",
);

// Une décision sur un envoi à vérifier réveille la file : confirmé, il est classé ;
// renvoyé, il repart du début. Une annulation ne touche qu’un envoi pas encore soumis.
async fn decider(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Extension(lecteur): Extension<Lecteur>,
    Path((id, decision)): Path<(String, String)>,
) -> Result<Json<Recu>, ApiError> {
    let renvoyer = match decision.as_str() {
        "confirm" => false,
        "retry" => true,
        "cancel" => return annuler(compte, db, id).await,
        _ => return Err(super::refus(ENVOI_INTROUVABLE)),
    };
    let numero = compte.account_id;
    let recu = sqlite(db, move |db| file::decider(db, numero, &id, renvoyer))
        .await?
        .ok_or_else(|| super::refus(ENVOI_INTROUVABLE))?;
    lecteur.appliquer(numero);
    Ok(Json(recu))
}

async fn annuler(
    compte: CompteAuthentifie,
    db: Arc<Database>,
    id: String,
) -> Result<Json<Recu>, ApiError> {
    let numero = compte.account_id;
    let recu = sqlite(db, move |db| file::annuler(db, numero, &id))
        .await?
        .ok_or_else(|| super::refus(ENVOI_INTROUVABLE))?;
    if recu.etat == "annule" {
        Ok(Json(recu))
    } else {
        Err(super::refus(ANNULATION_IMPOSSIBLE))
    }
}

async fn envoyer(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Extension(lecteur): Extension<Lecteur>,
    Path(id): Path<String>,
    entree: Result<Json<Demande>, JsonRejection>,
) -> Result<(StatusCode, Json<Recu>), ApiError> {
    let invalide = || {
        api_error(
            StatusCode::BAD_REQUEST,
            "envoi_invalide",
            "Demande d’envoi invalide.",
        )
    };
    let Json(demande) = entree.map_err(|_| invalide())?;
    if !identifiant(&demande.operation)
        || !identifiant(&id)
        || !demande.programmation_lisible()
        || !crate::remontees::date_lisible(demande.remonter_le, crate::horloge::maintenant())
    {
        return Err(invalide());
    }
    let numero = compte.account_id;
    let inscrire = |source| {
        let (adresse, id, demande) = (compte.address.clone(), id.clone(), demande.clone());
        sqlite(db.clone(), move |db| {
            file::inscrire(db, numero, &id, &adresse, &demande, source)
        })
    };
    let mut issue = inscrire(None).await?;
    if let file::Issue::Source(cle, chemin) = issue {
        let source = lecteur
            .contenu(numero, cle, &chemin)
            .await
            .ok()
            .flatten()
            .ok_or_else(|| Obstacle::Pieces.reponse())?;
        issue = inscrire(Some(source)).await?;
    }
    match issue {
        file::Issue::EnFile(recu) => {
            // La remontée suit la lettre de cette demande ; un renvoi sans date l’annule.
            let (operation, date) = (demande.operation.clone(), demande.remonter_le);
            sqlite(db, move |db| {
                Ok(crate::remontees::stockage::retenir(
                    &*db.writer()?,
                    numero,
                    &operation,
                    date,
                )?)
            })
            .await?;
            lecteur.appliquer(numero);
            Ok((StatusCode::ACCEPTED, Json(recu)))
        }
        file::Issue::Refus(obstacle) => Err(obstacle.reponse()),
        file::Issue::Source(..) => Err(Obstacle::Pieces.reponse()),
    }
}

/// Le reçu. Consulter un envoi à vérifier relance sa recherche dans Envoyés.
async fn lire(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Extension(lecteur): Extension<Lecteur>,
    Path(id): Path<String>,
) -> Result<Json<Recu>, ApiError> {
    let numero = compte.account_id;
    let recu = sqlite(db, move |db| Ok(file::lire(&*db.reader()?, numero, &id)?))
        .await?
        .ok_or_else(|| super::refus(ENVOI_INTROUVABLE))?;
    if recu.etat == "incertain" {
        lecteur.appliquer(numero);
    }
    Ok(Json(recu))
}
