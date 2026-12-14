//! Règles de tri du compte actif. Infomaniak les applique à la réception, même navigateur
//! fermé ; Pli les gère par l’API des filtres de la boîte, avec le jeton d’API que
//! l’utilisateur lui confie, chiffré en base. Après chaque écriture comme après chaque refus,
//! Pli relit les règles chez l’hébergeur et remplace sa copie de lecture : la réponse porte
//! toujours l’état relu, jamais l’état demandé. Quand la relecture échoue, elle porte la
//! dernière copie et sa date.
mod stockage;
#[cfg(test)]
mod tests;

use std::sync::Arc;

use axum::{
    Extension, Json, Router,
    extract::{
        Query, State,
        rejection::{JsonRejection, QueryRejection},
    },
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{get, put},
};
use ring::aead::LessSafeKey;
use serde::{Deserialize, Serialize, de::DeserializeOwned};

use crate::{
    db::Database,
    http::{ApiError, api_error, unavailable},
    infomaniak_api::{Api, Filtre, Refus},
    lecture::sqlite,
    session::{CompteAuthentifie, Jeton, chiffrer_jeton, dechiffrer_jeton},
};
use stockage::Etat;

/// Longueur maximale d’un jeton d’API confié, en octets.
const JETON_MAX: usize = 512;

pub(crate) struct Regles {
    api: Api,
    cle: Option<LessSafeKey>,
}

impl Regles {
    pub(crate) fn new(api: Api, cle: Option<LessSafeKey>) -> Self {
        Self { api, cle }
    }
}

pub(crate) fn router(regles: Regles) -> Router<Arc<Database>> {
    Router::new()
        .route(
            "/v1/rules",
            get(lire)
                .post(ecrire::<Filtre>)
                .patch(ecrire::<Modification>)
                .delete(supprimer),
        )
        .route("/v1/rules/activation", put(ecrire::<Activation>))
        .route("/v1/rules/order", put(ecrire::<Ordre>))
        .route("/v1/rules/access", put(confier).delete(oublier))
        .layer(Extension(Arc::new(regles)))
}

/// Une écriture demandée à l’hébergeur.
enum Ecriture {
    Creer(Filtre),
    Modifier { ancien: String, filtre: Filtre },
    Activer { nom: String, active: bool },
    Supprimer(String),
    Reordonner(Vec<String>),
}

/// Statut, code et message d’un refus.
pub(crate) type Explication = (StatusCode, &'static str, &'static str);

pub(crate) const ACCES_ABSENT: Explication = (
    StatusCode::CONFLICT,
    "acces_absent",
    "Aucun jeton d’API Infomaniak n’est confié pour cette boîte.",
);

pub(crate) fn explication(refus: Refus) -> Explication {
    match refus {
        Refus::Jeton => (
            StatusCode::CONFLICT,
            "jeton_refuse",
            "Infomaniak refuse le jeton d’API : expiré, révoqué ou sans le périmètre « mail ».",
        ),
        Refus::Droit => (
            StatusCode::FORBIDDEN,
            "droit_manquant",
            "Infomaniak refuse l’opération : le droit « Gérer les règles » manque sur cette adresse.",
        ),
        Refus::Introuvable => (
            StatusCode::CONFLICT,
            "introuvable",
            "Infomaniak ne trouve pas ce Service Mail, cette adresse ou cette règle.",
        ),
        Refus::Regle => (
            StatusCode::UNPROCESSABLE_ENTITY,
            "regle_refusee",
            "Infomaniak refuse cette règle.",
        ),
        Refus::Cadence => (
            StatusCode::TOO_MANY_REQUESTS,
            "cadence_depassee",
            "Infomaniak limite le nombre de requêtes : réessayez dans une minute.",
        ),
        Refus::Indisponible => (
            StatusCode::BAD_GATEWAY,
            "hebergeur_indisponible",
            "Infomaniak ne répond pas.",
        ),
    }
}

#[derive(Serialize)]
struct Echec {
    code: &'static str,
    message: &'static str,
    #[serde(flatten)]
    etat: Etat,
}

fn repondre(etat: Etat, refus: Option<Explication>) -> Response {
    let Some((statut, code, message)) = refus else {
        return Json(etat).into_response();
    };
    // Le code seulement : ni jeton, ni adresse, ni nom de règle.
    tracing::warn!(code, "Règles de tri refusées");
    (
        statut,
        Json(Echec {
            code,
            message,
            etat,
        }),
    )
        .into_response()
}

/// Le Service Mail et le jeton d’API que le compte a confiés, déchiffré ; rien tant
/// qu’aucun jeton ne l’est. Les règles, la réponse d’absence et la redirection s’en servent.
pub(crate) async fn acces_confie(
    db: Arc<Database>,
    cle: Option<&LessSafeKey>,
    compte: i64,
) -> Result<Option<(i64, String)>, ApiError> {
    let acces = sqlite(db, move |db| stockage::acces(db, compte)).await?;
    let Some(mut acces) = acces else {
        return Ok(None);
    };
    let cle = cle.ok_or_else(|| unavailable("Clé absente"))?;
    let jeton =
        dechiffrer_jeton(cle, Jeton::Boite, compte, &mut acces.jeton).map_err(unavailable)?;
    Ok(Some((acces.hebergement, jeton)))
}

/// Un jeton d’API plausible : non vide, de 512 octets au plus, sans blanc ni commande.
pub(crate) fn jeton_valable(jeton: &str) -> bool {
    !jeton.is_empty()
        && jeton.len() <= JETON_MAX
        && !jeton.chars().any(|c| c.is_control() || c.is_whitespace())
}

/// Le nom de la boîte chez l’hébergeur : ce qui précède l’@ de son adresse.
pub(crate) fn nom_de_boite(adresse: &str) -> &str {
    adresse.rsplit_once('@').map_or(adresse, |(nom, _)| nom)
}

impl Regles {
    /// Fait l’écriture éventuelle, relit les règles chez l’hébergeur et répond l’état relu.
    async fn operer(
        &self,
        db: Arc<Database>,
        compte: CompteAuthentifie,
        ecriture: Option<Ecriture>,
    ) -> Result<Response, ApiError> {
        let id = compte.account_id;
        let Some((hebergement, jeton)) = acces_confie(db.clone(), self.cle.as_ref(), id).await?
        else {
            let refus = ecriture.is_some().then_some(ACCES_ABSENT);
            return Ok(repondre(Etat::default(), refus));
        };
        let boite = self
            .api
            .boite(hebergement, nom_de_boite(&compte.address), &jeton);
        let issue = match ecriture {
            None => Ok(()),
            Some(Ecriture::Creer(filtre)) => boite.creer(&filtre).await,
            Some(Ecriture::Modifier { ancien, filtre }) => boite.modifier(&ancien, &filtre).await,
            Some(Ecriture::Activer { nom, active }) => boite.activer(&nom, active).await,
            Some(Ecriture::Supprimer(nom)) => boite.supprimer(&nom).await,
            Some(Ecriture::Reordonner(ordre)) => boite.reordonner(&ordre).await,
        };
        let relu = boite.lister().await;
        let refus = issue.err().or_else(|| relu.as_ref().err().copied());
        let etat = sqlite(db, move |db| {
            if let Ok(regles) = &relu {
                stockage::remplacer(db, id, regles)?;
            }
            stockage::etat(db, id)
        })
        .await?;
        Ok(repondre(etat, refus.map(explication)))
    }
}

fn requete_invalide() -> Result<Response, ApiError> {
    Err(api_error(
        StatusCode::UNPROCESSABLE_ENTITY,
        "requete_invalide",
        "Requête de règle invalide.",
    ))
}

async fn lire(
    State(db): State<Arc<Database>>,
    Extension(regles): Extension<Arc<Regles>>,
    compte: CompteAuthentifie,
) -> Result<Response, ApiError> {
    regles.operer(db, compte, None).await
}

/// Une écriture lue dans le corps JSON de la requête.
async fn ecrire<D: DeserializeOwned + Into<Ecriture>>(
    State(db): State<Arc<Database>>,
    Extension(regles): Extension<Arc<Regles>>,
    compte: CompteAuthentifie,
    corps: Result<Json<D>, JsonRejection>,
) -> Result<Response, ApiError> {
    let Ok(Json(demande)) = corps else {
        return requete_invalide();
    };
    regles.operer(db, compte, Some(demande.into())).await
}

impl From<Filtre> for Ecriture {
    fn from(filtre: Filtre) -> Self {
        Self::Creer(filtre)
    }
}

#[derive(Deserialize)]
struct Modification {
    old_name: String,
    #[serde(flatten)]
    filtre: Filtre,
}

impl From<Modification> for Ecriture {
    fn from(demande: Modification) -> Self {
        Self::Modifier {
            ancien: demande.old_name,
            filtre: demande.filtre,
        }
    }
}

#[derive(Deserialize)]
struct Activation {
    name: String,
    is_enabled: bool,
}

impl From<Activation> for Ecriture {
    fn from(demande: Activation) -> Self {
        Self::Activer {
            nom: demande.name,
            active: demande.is_enabled,
        }
    }
}

#[derive(Deserialize)]
struct Ordre {
    order: Vec<String>,
}

impl From<Ordre> for Ecriture {
    fn from(demande: Ordre) -> Self {
        Self::Reordonner(demande.order)
    }
}

#[derive(Deserialize)]
struct Nom {
    name: String,
}

/// La suppression nomme sa règle dans l’adresse.
async fn supprimer(
    State(db): State<Arc<Database>>,
    Extension(regles): Extension<Arc<Regles>>,
    compte: CompteAuthentifie,
    nom: Result<Query<Nom>, QueryRejection>,
) -> Result<Response, ApiError> {
    let Ok(Query(Nom { name })) = nom else {
        return requete_invalide();
    };
    regles
        .operer(db, compte, Some(Ecriture::Supprimer(name)))
        .await
}

#[derive(Deserialize)]
struct Confiance {
    token: String,
    mail_hosting_id: i64,
}

/// Confie le jeton d’API et le Service Mail de la boîte, puis relit ses règles.
async fn confier(
    State(db): State<Arc<Database>>,
    Extension(regles): Extension<Arc<Regles>>,
    compte: CompteAuthentifie,
    corps: Result<Json<Confiance>, JsonRejection>,
) -> Result<Response, ApiError> {
    let Ok(Json(Confiance {
        token,
        mail_hosting_id,
    })) = corps
    else {
        return requete_invalide();
    };
    let token = token.trim();
    if !jeton_valable(token) || mail_hosting_id <= 0 {
        return requete_invalide();
    }
    let cle = regles
        .cle
        .as_ref()
        .ok_or_else(|| unavailable("Clé absente"))?;
    let id = compte.account_id;
    let scelle = chiffrer_jeton(cle, Jeton::Boite, id, token.to_owned()).map_err(unavailable)?;
    sqlite(db.clone(), move |db| {
        stockage::confier(db, id, mail_hosting_id, &scelle)
    })
    .await?;
    regles.operer(db, compte, None).await
}

/// Oublie le jeton et la copie des règles : les règles restent chez l’hébergeur.
async fn oublier(
    State(db): State<Arc<Database>>,
    compte: CompteAuthentifie,
) -> Result<Json<Etat>, ApiError> {
    let id = compte.account_id;
    sqlite(db, move |db| stockage::oublier(db, id)).await?;
    Ok(Json(Etat::default()))
}
