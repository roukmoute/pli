//! kDrive du compte actif : la liaison, le parcours de ses dossiers et la copie d’un de ses
//! fichiers comme pièce figée d’un brouillon. `ServiceDeFichiers` abstrait le service ;
//! kDrive en est la première implémentation. L’administration peut désactiver
//! l’intégration : ses routes refusent alors, et l’état lu dit qu’elle est absente.
pub(crate) mod stockage;
#[cfg(test)]
mod tests;

use std::{path::Path, sync::Arc};

use axum::{
    Extension, Json, Router,
    extract::{
        Path as Chemin, Query, State,
        rejection::{JsonRejection, QueryRejection},
    },
    http::StatusCode,
    response::Response,
    routing::{get, post},
};
use ring::aead::LessSafeKey;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    brouillons::{Limite, copier, repondre_copie},
    db::Database,
    http::{ApiError, api_error, unavailable},
    infomaniak_api::{Api, Echec, ElementKdrive, Kdrive, Refus},
    lecture::sqlite,
    mes_fichiers::{nouvel_identifiant, quota::Quota, stockage::Fichier, stockage::nom_valide},
    operations::identifiant,
    regles::jeton_valable,
    session::{CompteAuthentifie, Jeton, chiffrer_jeton, dechiffrer_jeton},
};

/// Le dossier racine d’un kDrive.
const RACINE: i64 = 1;

/// Un élément d’un dossier du service : un dossier ou un fichier, avec sa taille et son
/// type, et s’il est signalé par l’antivirus de l’hébergeur.
#[derive(Debug, PartialEq, Serialize)]
pub(crate) struct Element {
    id: i64,
    nom: String,
    dossier: bool,
    taille: Option<u64>,
    media: Option<String>,
    signale: bool,
}

/// Une page d’un dossier, et le curseur de la suivante.
#[derive(Debug, PartialEq, Serialize)]
pub(crate) struct Page {
    elements: Vec<Element>,
    suite: Option<String>,
}

/// Un service de fichiers lié à une boîte : parcourir ses dossiers, lire un fichier, le
/// télécharger.
pub(crate) trait ServiceDeFichiers {
    async fn page(&self, dossier: i64, curseur: Option<&str>) -> Result<Page, Refus>;
    async fn fichier(&self, id: i64) -> Result<Element, Refus>;
    async fn telecharger(&self, id: i64, vers: &Path, taille: u64) -> Result<(), Echec>;
}

impl From<ElementKdrive> for Element {
    fn from(element: ElementKdrive) -> Self {
        Self {
            dossier: element.est_dossier(),
            signale: element.signale(),
            id: element.id,
            nom: element.name,
            taille: element.size,
            media: element.mime_type,
        }
    }
}

impl ServiceDeFichiers for Kdrive<'_> {
    async fn page(&self, dossier: i64, curseur: Option<&str>) -> Result<Page, Refus> {
        let page = self.lister(dossier, curseur).await?;
        Ok(Page {
            elements: page.elements.into_iter().map(Element::from).collect(),
            suite: page.suite,
        })
    }

    async fn fichier(&self, id: i64) -> Result<Element, Refus> {
        self.element(id).await.map(Element::from)
    }

    async fn telecharger(&self, id: i64, vers: &Path, taille: u64) -> Result<(), Echec> {
        Kdrive::telecharger(self, id, vers, taille).await
    }
}

pub(crate) struct Integration {
    api: Api,
    cle: Option<LessSafeKey>,
}

impl Integration {
    pub(crate) fn new(api: Api, cle: Option<LessSafeKey>) -> Self {
        Self { api, cle }
    }
}

pub(crate) fn router(
    integration: Integration,
    limite: Limite,
    quota: Quota,
) -> Router<Arc<Database>> {
    Router::new()
        .route("/v1/kdrive", get(lire).put(lier).delete(delier))
        .route("/v1/kdrive/files", get(parcourir))
        .route("/v1/drafts/{id}/attachments/kdrive", post(joindre))
        .layer(Extension(Arc::new(integration)))
        .layer(Extension(limite))
        .layer(Extension(quota))
}

/// Statut, code et message d’un refus.
type Explication = (StatusCode, &'static str, &'static str);

const DESACTIVEE: Explication = (
    StatusCode::FORBIDDEN,
    "integration_desactivee",
    "L’administration a désactivé kDrive.",
);
const NON_LIE: Explication = (
    StatusCode::CONFLICT,
    "kdrive_non_lie",
    "Aucun kDrive n’est lié à cette boîte.",
);

const INVALIDE: Explication = (
    StatusCode::UNPROCESSABLE_ENTITY,
    "requete_invalide",
    "Requête kDrive invalide.",
);

fn refus((statut, code, message): Explication) -> ApiError {
    api_error(statut, code, message)
}

/// Le refus du service, nommé pour l’écran.
fn explication(refus: Refus) -> Explication {
    match refus {
        Refus::Jeton => (
            StatusCode::CONFLICT,
            "acces_revoque",
            "Infomaniak refuse le jeton de ce kDrive : expiré, révoqué ou sans le périmètre « drive ». Liez-le de nouveau.",
        ),
        Refus::Droit => (
            StatusCode::FORBIDDEN,
            "droit_manquant",
            "Infomaniak refuse l’accès à ce kDrive ou à ce fichier.",
        ),
        Refus::Introuvable => (
            StatusCode::CONFLICT,
            "introuvable",
            "Infomaniak ne trouve pas ce kDrive, ce dossier ou ce fichier.",
        ),
        Refus::Regle => (
            StatusCode::UNPROCESSABLE_ENTITY,
            "demande_refusee",
            "Infomaniak refuse cette demande.",
        ),
        Refus::Cadence => (
            StatusCode::TOO_MANY_REQUESTS,
            "cadence_depassee",
            "Infomaniak limite le nombre de requêtes : réessayez dans une minute.",
        ),
        Refus::Indisponible => (
            StatusCode::BAD_GATEWAY,
            "service_indisponible",
            "kDrive ne répond pas.",
        ),
    }
}

fn refus_du_service(cause: Refus) -> ApiError {
    refus(explication(cause))
}

async fn active(db: &Arc<Database>) -> Result<bool, ApiError> {
    sqlite(db.clone(), |db| Ok(stockage::active(&*db.reader()?)?)).await
}

/// L’intégration permise, ou son refus.
async fn permise(db: &Arc<Database>) -> Result<(), ApiError> {
    if active(db).await? {
        Ok(())
    } else {
        Err(refus(DESACTIVEE))
    }
}

impl Integration {
    /// Le kDrive lié à la boîte et son jeton déchiffré ; rien sans liaison.
    async fn lie(
        &self,
        db: &Arc<Database>,
        compte: i64,
    ) -> Result<Option<(stockage::Liaison, String)>, ApiError> {
        let liaison = sqlite(db.clone(), move |db| stockage::liaison(db, compte)).await?;
        let Some(mut liaison) = liaison else {
            return Ok(None);
        };
        let cle = self
            .cle
            .as_ref()
            .ok_or_else(|| unavailable("Clé absente"))?;
        let jeton = dechiffrer_jeton(cle, Jeton::Kdrive, compte, &mut liaison.jeton)
            .map_err(unavailable)?;
        Ok(Some((liaison, jeton)))
    }

    /// Le kDrive lié, prêt à servir, ou le refus de qui n’en a pas.
    async fn kdrive(
        &self,
        db: &Arc<Database>,
        compte: i64,
    ) -> Result<(stockage::Liaison, String), ApiError> {
        permise(db).await?;
        self.lie(db, compte).await?.ok_or_else(|| refus(NON_LIE))
    }

    /// L’état de l’intégration pour la boîte : permise ou non, et le kDrive lié avec ce
    /// qu’en dit le service à l’instant.
    async fn etat(&self, db: &Arc<Database>, compte: i64) -> Result<Value, ApiError> {
        if !active(db).await? {
            return Ok(json!({ "active": false, "liaison": null }));
        }
        let Some((liaison, jeton)) = self.lie(db, compte).await? else {
            return Ok(json!({ "active": true, "liaison": null }));
        };
        let etat = match self.api.kdrive(liaison.drive, &jeton).lire().await {
            Ok(_) => "pret",
            Err(Refus::Jeton) => "revoque",
            Err(Refus::Introuvable | Refus::Droit) => "introuvable",
            Err(_) => "indisponible",
        };
        Ok(json!({
            "active": true,
            "liaison": {
                "drive": liaison.drive,
                "nom": liaison.nom,
                "lie_a": liaison.lie_a,
                "etat": etat,
            },
        }))
    }
}

async fn lire(
    State(db): State<Arc<Database>>,
    Extension(integration): Extension<Arc<Integration>>,
    compte: CompteAuthentifie,
) -> Result<Json<Value>, ApiError> {
    integration.etat(&db, compte.account_id).await.map(Json)
}

#[derive(Deserialize)]
struct Liaison {
    token: String,
    drive_id: i64,
}

/// Lie la boîte au kDrive que le jeton ouvre ; le service doit le reconnaître.
async fn lier(
    State(db): State<Arc<Database>>,
    Extension(integration): Extension<Arc<Integration>>,
    compte: CompteAuthentifie,
    corps: Result<Json<Liaison>, JsonRejection>,
) -> Result<Json<Value>, ApiError> {
    permise(&db).await?;
    let Ok(Json(Liaison { token, drive_id })) = corps else {
        return Err(refus(INVALIDE));
    };
    let token = token.trim();
    if !jeton_valable(token) || drive_id <= 0 {
        return Err(refus(INVALIDE));
    }
    let cle = integration
        .cle
        .as_ref()
        .ok_or_else(|| unavailable("Clé absente"))?;
    let drive = integration
        .api
        .kdrive(drive_id, token)
        .lire()
        .await
        .map_err(refus_du_service)?;
    let id = compte.account_id;
    let scelle = chiffrer_jeton(cle, Jeton::Kdrive, id, token.to_owned()).map_err(unavailable)?;
    sqlite(db.clone(), move |db| {
        stockage::lier(db, id, drive_id, &drive.name, &scelle)
    })
    .await?;
    integration.etat(&db, id).await.map(Json)
}

/// Délie la boîte : Pli oublie le jeton, et plus rien ne se choisit dans ce kDrive.
async fn delier(
    State(db): State<Arc<Database>>,
    Extension(integration): Extension<Arc<Integration>>,
    compte: CompteAuthentifie,
) -> Result<Json<Value>, ApiError> {
    let id = compte.account_id;
    sqlite(db.clone(), move |db| stockage::delier(db, id)).await?;
    integration.etat(&db, id).await.map(Json)
}

#[derive(Deserialize)]
struct Parcours {
    dossier: Option<i64>,
    curseur: Option<String>,
}

/// Une page d’un dossier du kDrive lié ; sans dossier, la racine.
async fn parcourir(
    State(db): State<Arc<Database>>,
    Extension(integration): Extension<Arc<Integration>>,
    compte: CompteAuthentifie,
    parcours: Result<Query<Parcours>, QueryRejection>,
) -> Result<Json<Page>, ApiError> {
    let Ok(Query(parcours)) = parcours else {
        return Err(refus(INVALIDE));
    };
    let dossier = parcours.dossier.unwrap_or(RACINE);
    if dossier <= 0 {
        return Err(refus(INVALIDE));
    }
    let (liaison, jeton) = integration.kdrive(&db, compte.account_id).await?;
    let kdrive = integration.api.kdrive(liaison.drive, &jeton);
    kdrive
        .page(dossier, parcours.curseur.as_deref())
        .await
        .map(Json)
        .map_err(refus_du_service)
}

#[derive(Deserialize)]
struct Copie {
    /// Identifiant de la nouvelle pièce, choisi par le navigateur.
    piece: String,
    fichier: i64,
}

/// Le fichier du service, pourvu qu’il se joigne : un fichier, que l’antivirus ne signale
/// pas, d’une taille connue.
async fn joignable<S: ServiceDeFichiers>(service: &S, id: i64) -> Result<(Element, u64), ApiError> {
    let element = service.fichier(id).await.map_err(refus_du_service)?;
    if element.signale {
        return Err(api_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "fichier_signale",
            "L’antivirus d’Infomaniak signale ce fichier : il ne se joint pas.",
        ));
    }
    match element.taille {
        Some(taille) if !element.dossier => Ok((element, taille)),
        _ => Err(api_error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "fichier_invalide",
            "Seul un fichier se joint.",
        )),
    }
}

/// Télécharge le fichier dans un emplacement provisoire du compte, sous le dossier des
/// fichiers ; un échec n’y laisse rien.
async fn telecharger<S: ServiceDeFichiers>(
    service: &S,
    db: &Database,
    (compte, id, taille): (i64, i64, u64),
) -> Result<String, ApiError> {
    let emplacement = format!(
        "{compte}/kdrive-{}.part",
        nouvel_identifiant().map_err(unavailable)?
    );
    let chemin = db.fichiers().join(&emplacement);
    if let Some(dossier) = chemin.parent() {
        tokio::fs::create_dir_all(dossier)
            .await
            .map_err(unavailable)?;
    }
    match service.telecharger(id, &chemin, taille).await {
        Ok(()) => Ok(emplacement),
        Err(echec) => {
            let _ = tokio::fs::remove_file(&chemin).await;
            Err(match echec {
                Echec::Refus(cause) => refus_du_service(cause),
                Echec::Disque(panne) => unavailable(panne),
            })
        }
    }
}

/// Le type que kDrive annonce, s’il a la forme d’un type de média ; sinon le type par défaut.
fn media_retenu(media: Option<String>) -> String {
    media
        .filter(|media| media.contains('/') && media.len() <= 127)
        .unwrap_or_else(|| "application/octet-stream".into())
}

/// Joint au brouillon une copie figée d’un fichier du kDrive lié.
async fn joindre(
    State(db): State<Arc<Database>>,
    Extension(integration): Extension<Arc<Integration>>,
    Extension(limite): Extension<Limite>,
    Extension(quota): Extension<Quota>,
    compte: CompteAuthentifie,
    Chemin(brouillon): Chemin<String>,
    corps: Result<Json<Copie>, JsonRejection>,
) -> Result<Response, ApiError> {
    let Ok(Json(demande)) = corps else {
        return Err(refus(INVALIDE));
    };
    if !identifiant(&demande.piece) || demande.fichier <= 0 {
        return Err(refus(INVALIDE));
    }
    let compte = compte.account_id;
    let (liaison, jeton) = integration.kdrive(&db, compte).await?;
    let kdrive = integration.api.kdrive(liaison.drive, &jeton);
    let (element, taille) = joignable(&kdrive, demande.fichier).await?;
    if taille > limite.0 {
        return Ok(repondre_copie(crate::brouillons::Copie::TropGrosse, limite));
    }
    let emplacement = telecharger(&kdrive, &db, (compte, demande.fichier, taille)).await?;
    let media = media_retenu(element.media);
    let source = Fichier {
        nom: nom_valide(&element.nom).unwrap_or_else(|| "fichier-kdrive".into()),
        media,
        taille,
        emplacement,
    };
    let provisoire = db.fichiers().join(&source.emplacement);
    let copie = sqlite(db, move |db| {
        copier(
            db,
            compte,
            &brouillon,
            &demande.piece,
            &source,
            limite,
            quota,
        )
    })
    .await;
    let _ = tokio::fs::remove_file(provisoire).await;
    Ok(repondre_copie(copie?, limite))
}
