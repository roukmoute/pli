//! « Mes fichiers » : les fichiers que chaque compte garde sur le serveur, rangés dans des
//! dossiers. Un fichier s’importe en flux, se renomme, se déplace, se télécharge et se
//! supprime. Ses octets comptent dans le quota du compte, avec les pièces de ses brouillons.
pub(crate) mod quota;
pub(crate) mod stockage;
#[cfg(test)]
mod tests;

use std::{path::Path as Chemin, sync::Arc};

use axum::{
    Extension, Json, Router,
    body::Body,
    extract::{
        DefaultBodyLimit, Path, Query, State,
        rejection::{JsonRejection, QueryRejection},
    },
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, patch, post},
};
use futures_util::StreamExt;
use percent_encoding::{NON_ALPHANUMERIC, percent_decode_str, utf8_percent_encode};
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Deserializer, Serialize};
use tokio::io::AsyncWriteExt;

use crate::{
    Error,
    db::Database,
    http::{ApiError, api_error, unavailable},
    lecture::sqlite,
    session::CompteAuthentifie,
};
use quota::{Espace, Quota};
use stockage::{Changement, Entree, Fichier, Modification, Nouveau, Repere};

pub(crate) fn router(quota: Quota) -> Router<Arc<Database>> {
    Router::new()
        .route(
            "/v1/files",
            get(lister)
                .post(importer)
                .layer(DefaultBodyLimit::disable()),
        )
        .route("/v1/files/folders", post(creer_dossier))
        .route("/v1/files/{id}", patch(modifier).delete(supprimer))
        .route("/v1/files/{id}/content", get(telecharger))
        .layer(Extension(quota))
}

/// Identifiant aléatoire au format d’un UUID v4.
pub(crate) fn nouvel_identifiant() -> Result<String, Error> {
    let mut octets = [0u8; 16];
    SystemRandom::new()
        .fill(&mut octets)
        .map_err(|_| "Aléa système indisponible.")?;
    octets[6] = (octets[6] & 0x0f) | 0x40;
    octets[8] = (octets[8] & 0x3f) | 0x80;
    let hex = hex::encode(octets);
    Ok(format!(
        "{}-{}-{}-{}-{}",
        &hex[..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..]
    ))
}

fn erreur(statut: StatusCode, code: &'static str, message: &'static str) -> Response {
    api_error(statut, code, message).into_response()
}

fn dossier_introuvable() -> Response {
    erreur(
        StatusCode::NOT_FOUND,
        "dossier_introuvable",
        "Ce dossier est introuvable.",
    )
}

fn introuvable() -> Response {
    erreur(
        StatusCode::NOT_FOUND,
        "fichier_introuvable",
        "Ce fichier est introuvable.",
    )
}

fn refus_du_nom() -> ApiError {
    api_error(
        StatusCode::UNPROCESSABLE_ENTITY,
        "nom_invalide",
        "Un nom tient en 1 à 255 caractères, sans barre oblique.",
    )
}

fn nom_invalide() -> Response {
    refus_du_nom().into_response()
}

fn nom_pris() -> Response {
    erreur(
        StatusCode::CONFLICT,
        "nom_pris",
        "Ce dossier contient déjà une entrée de ce nom.",
    )
}

fn demande_invalide() -> Response {
    erreur(
        StatusCode::BAD_REQUEST,
        "demande_invalide",
        "Demande invalide.",
    )
}

#[derive(Deserialize)]
struct Destination {
    dossier: Option<String>,
}

/// Un dossier ouvert : le chemin qui y mène, ses entrées et l’espace du compte.
#[derive(Serialize)]
struct Contenu {
    dossier: Option<String>,
    chemin: Vec<Repere>,
    entrees: Vec<Entree>,
    espace: Espace,
}

async fn lister(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Extension(quota): Extension<Quota>,
    destination: Result<Query<Destination>, QueryRejection>,
) -> Response {
    let Ok(Query(Destination { dossier })) = destination else {
        return demande_invalide();
    };
    let compte = compte.account_id;
    let lu = sqlite(db, move |db| {
        let lecteur = db.reader()?;
        if !stockage::dossier_connu(&lecteur, compte, dossier.as_deref())? {
            return Ok(None);
        }
        Ok(Some(Contenu {
            chemin: stockage::chemin(&lecteur, compte, dossier.as_deref())?,
            entrees: stockage::lister(&lecteur, compte, dossier.as_deref())?,
            espace: quota::espace(&lecteur, compte, quota)?,
            dossier,
        }))
    })
    .await;
    match lu {
        Ok(Some(contenu)) => Json(contenu).into_response(),
        Ok(None) => dossier_introuvable(),
        Err(panne) => panne.into_response(),
    }
}

/// Ce que le navigateur déclare du fichier qu’il envoie : son nom, encodé en pourcentages,
/// son type et sa taille.
struct Declaration {
    nom: String,
    media: String,
    taille: u64,
}

fn declaration(entetes: &HeaderMap) -> Result<Declaration, ApiError> {
    let texte = |nom: &str| entetes.get(nom).and_then(|v| v.to_str().ok());
    let nom = texte("x-pli-nom")
        .and_then(|nom| percent_decode_str(nom).decode_utf8().ok())
        .and_then(|nom| stockage::nom_valide(&nom))
        .ok_or_else(refus_du_nom)?;
    let media = texte("content-type")
        .filter(|media| media.contains('/') && media.len() <= 127)
        .unwrap_or("application/octet-stream")
        .to_string();
    let taille = texte("content-length")
        .and_then(|taille| taille.parse().ok())
        .ok_or_else(|| {
            api_error(
                StatusCode::LENGTH_REQUIRED,
                "taille_absente",
                "La taille du fichier doit être annoncée.",
            )
        })?;
    Ok(Declaration { nom, media, taille })
}

/// Pourquoi l’écriture d’un fichier reçu s’arrête.
enum Ecriture {
    /// Le corps ne fait pas la taille annoncée.
    Inexacte,
    Interrompue,
    Panne(std::io::Error),
}

impl From<std::io::Error> for Ecriture {
    fn from(panne: std::io::Error) -> Self {
        Self::Panne(panne)
    }
}

/// Écrit le corps au fil de son arrivée, sans dépasser la taille annoncée.
async fn ecrire(corps: Body, chemin: &Chemin, taille: u64) -> Result<(), Ecriture> {
    if let Some(dossier) = chemin.parent() {
        tokio::fs::create_dir_all(dossier).await?;
    }
    let mut fichier = tokio::fs::File::create(chemin).await?;
    let mut flux = corps.into_data_stream();
    let mut recu = 0u64;
    while let Some(morceau) = flux.next().await {
        let morceau = morceau.map_err(|_| Ecriture::Interrompue)?;
        recu += morceau.len() as u64;
        if recu > taille {
            return Err(Ecriture::Inexacte);
        }
        fichier.write_all(&morceau).await?;
    }
    if recu != taille {
        return Err(Ecriture::Inexacte);
    }
    fichier.sync_all().await?;
    Ok(())
}

/// Issue de l’enregistrement d’un fichier dont les octets sont écrits.
enum Ajout {
    Fait(Entree),
    DossierInconnu,
    Plein(Espace),
}

fn enregistrer(
    db: &Database,
    compte: i64,
    quota: Quota,
    nouveau: &Nouveau,
) -> Result<Ajout, Error> {
    let mut ecrivain = db.writer()?;
    let tx = ecrivain.transaction()?;
    if !stockage::dossier_connu(&tx, compte, nouveau.parent)? {
        return Ok(Ajout::DossierInconnu);
    }
    let espace = quota::espace(&tx, compte, quota)?;
    if espace.manque(nouveau.taille) {
        return Ok(Ajout::Plein(espace));
    }
    let entree = stockage::ajouter_fichier(&tx, compte, nouveau)?;
    tx.commit()?;
    Ok(Ajout::Fait(entree))
}

/// Vérifie la destination et l’espace avant de recevoir les octets.
fn preparer(
    db: &Database,
    compte: i64,
    quota: Quota,
    dossier: Option<&str>,
    taille: u64,
) -> Result<Result<(), Ajout>, Error> {
    let lecteur = db.reader()?;
    if !stockage::dossier_connu(&lecteur, compte, dossier)? {
        return Ok(Err(Ajout::DossierInconnu));
    }
    let espace = quota::espace(&lecteur, compte, quota)?;
    Ok(if espace.manque(taille) {
        Err(Ajout::Plein(espace))
    } else {
        Ok(())
    })
}

fn refus_d_ajout(ajout: Ajout, taille: u64) -> Response {
    match ajout {
        Ajout::Fait(entree) => (StatusCode::CREATED, Json(entree)).into_response(),
        Ajout::DossierInconnu => dossier_introuvable(),
        Ajout::Plein(espace) => quota::refus(espace, taille),
    }
}

/// Importe un fichier en flux. Le corps est le fichier ; `X-Pli-Nom` porte son nom encodé
/// en pourcentages. Un nom déjà pris dans le dossier devient « nom (2) ».
async fn importer(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Extension(quota): Extension<Quota>,
    destination: Result<Query<Destination>, QueryRejection>,
    entetes: HeaderMap,
    corps: Body,
) -> Response {
    let Ok(Query(Destination { dossier })) = destination else {
        return demande_invalide();
    };
    let declaree = match declaration(&entetes) {
        Ok(declaree) => declaree,
        Err(refus) => return refus.into_response(),
    };
    let compte = compte.account_id;
    let taille = declaree.taille;
    let (base, cible) = (db.clone(), dossier.clone());
    match sqlite(base, move |db| {
        preparer(db, compte, quota, cible.as_deref(), taille)
    })
    .await
    {
        Ok(Ok(())) => {}
        Ok(Err(refus)) => return refus_d_ajout(refus, taille),
        Err(panne) => return panne.into_response(),
    }
    let id = match nouvel_identifiant() {
        Ok(id) => id,
        Err(panne) => return unavailable(panne).into_response(),
    };
    let emplacement = format!("{compte}/mes-fichiers/{id}");
    let chemin = db.fichiers().join(&emplacement);
    if let Err(echec) = ecrire(corps, &chemin, taille).await {
        let _ = tokio::fs::remove_file(&chemin).await;
        return match echec {
            Ecriture::Inexacte => erreur(
                StatusCode::BAD_REQUEST,
                "taille_inexacte",
                "Le fichier reçu ne fait pas la taille annoncée.",
            ),
            Ecriture::Interrompue => demande_invalide(),
            Ecriture::Panne(panne) => unavailable(panne).into_response(),
        };
    }
    let issue = sqlite(db, move |db| {
        let nouveau = Nouveau {
            id: &id,
            parent: dossier.as_deref(),
            nom: &declaree.nom,
            media: &declaree.media,
            taille,
            emplacement: &emplacement,
        };
        enregistrer(db, compte, quota, &nouveau)
    })
    .await;
    match issue {
        Ok(ajout @ Ajout::Fait(_)) => refus_d_ajout(ajout, taille),
        Ok(refus) => {
            let _ = tokio::fs::remove_file(&chemin).await;
            refus_d_ajout(refus, taille)
        }
        Err(panne) => {
            let _ = tokio::fs::remove_file(&chemin).await;
            panne.into_response()
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NouveauDossier {
    nom: String,
    #[serde(default)]
    dossier: Option<String>,
}

async fn creer_dossier(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    demande: Result<Json<NouveauDossier>, JsonRejection>,
) -> Response {
    let Ok(Json(demande)) = demande else {
        return demande_invalide();
    };
    let Some(nom) = stockage::nom_valide(&demande.nom) else {
        return nom_invalide();
    };
    let compte = compte.account_id;
    let issue = sqlite(db, move |db| {
        let mut ecrivain = db.writer()?;
        let tx = ecrivain.transaction()?;
        let parent = demande.dossier.as_deref();
        if !stockage::dossier_connu(&tx, compte, parent)? {
            return Ok(Err(dossier_introuvable()));
        }
        let cree = stockage::ajouter_dossier(&tx, compte, &nouvel_identifiant()?, parent, &nom)?;
        tx.commit()?;
        Ok(cree.ok_or_else(nom_pris))
    })
    .await;
    match issue {
        Ok(Ok(entree)) => (StatusCode::CREATED, Json(entree)).into_response(),
        Ok(Err(refus)) => refus,
        Err(panne) => panne.into_response(),
    }
}

/// Distingue un champ absent d’un champ nul : `"dossier": null` ramène à la racine.
fn present<'de, D: Deserializer<'de>>(entree: D) -> Result<Option<Option<String>>, D::Error> {
    Option::<String>::deserialize(entree).map(Some)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Modifier {
    nom: Option<String>,
    #[serde(default, deserialize_with = "present")]
    dossier: Option<Option<String>>,
    version: Option<i64>,
}

async fn modifier(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Path(id): Path<String>,
    demande: Result<Json<Modifier>, JsonRejection>,
) -> Response {
    let Ok(Json(demande)) = demande else {
        return demande_invalide();
    };
    let nom = match demande.nom.as_deref().map(stockage::nom_valide) {
        Some(None) => return nom_invalide(),
        Some(valide) => valide,
        None => None,
    };
    let changement = Changement {
        nom,
        parent: demande.dossier,
        version: demande.version,
    };
    let compte = compte.account_id;
    let issue = sqlite(db, move |db| {
        let mut ecrivain = db.writer()?;
        let tx = ecrivain.transaction()?;
        let modification = stockage::modifier(&tx, compte, &id, changement)?;
        tx.commit()?;
        Ok(modification)
    })
    .await;
    match issue {
        Ok(Modification::Faite(entree)) => Json(entree).into_response(),
        Ok(Modification::Introuvable) => introuvable(),
        Ok(Modification::NomPris) => nom_pris(),
        Ok(Modification::VersionPerimee) => erreur(
            StatusCode::CONFLICT,
            "version_perimee",
            "Cette entrée a changé depuis sa lecture.",
        ),
        Ok(Modification::DestinationInvalide) => erreur(
            StatusCode::UNPROCESSABLE_ENTITY,
            "destination_invalide",
            "Un dossier ne se range ni en lui-même ni dans l’un de ses sous-dossiers.",
        ),
        Err(panne) => panne.into_response(),
    }
}

async fn supprimer(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Path(id): Path<String>,
) -> Response {
    let compte = compte.account_id;
    let issue = sqlite(db.clone(), move |db| {
        let mut ecrivain = db.writer()?;
        let tx = ecrivain.transaction()?;
        let retires = stockage::supprimer(&tx, compte, &id)?;
        tx.commit()?;
        Ok(retires)
    })
    .await;
    match issue {
        Ok(Some(emplacements)) => {
            // Les octets ne partent qu’une fois la suppression validée.
            for emplacement in emplacements {
                let _ = tokio::fs::remove_file(db.fichiers().join(emplacement)).await;
            }
            StatusCode::NO_CONTENT.into_response()
        }
        Ok(None) => introuvable(),
        Err(panne) => panne.into_response(),
    }
}

/// Sert le fichier en téléchargement, sans rendu possible dans la page.
async fn telecharger(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let compte = compte.account_id;
    let base = db.clone();
    let Some(fichier) = sqlite(base, move |db| {
        Ok(stockage::fichier(&*db.reader()?, compte, &id)?)
    })
    .await?
    else {
        return Ok(introuvable());
    };
    servir(&db, &fichier).await
}

/// Sert les octets du fichier en téléchargement : jamais rendus dans une page, ni gardés par
/// un cache partagé, ni annoncés à la page suivante par l’en-tête Referer.
pub(crate) async fn servir(db: &Database, fichier: &Fichier) -> Result<Response, ApiError> {
    let ouvert = tokio::fs::File::open(db.fichiers().join(&fichier.emplacement))
        .await
        .map_err(unavailable)?;
    let corps = Body::from_stream(tranches(ouvert));
    Ok((
        [
            (header::CONTENT_TYPE, "application/octet-stream".to_string()),
            (
                header::CONTENT_DISPOSITION,
                format!(
                    "attachment; filename*=UTF-8''{}",
                    utf8_percent_encode(&fichier.nom, NON_ALPHANUMERIC)
                ),
            ),
            (header::CONTENT_LENGTH, fichier.taille.to_string()),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff".into()),
            (
                header::CONTENT_SECURITY_POLICY,
                "default-src 'none'; sandbox".into(),
            ),
            (header::CACHE_CONTROL, "private, no-store".into()),
            (header::REFERRER_POLICY, "no-referrer".into()),
        ],
        corps,
    )
        .into_response())
}

/// Lit le fichier par tranches de 64 Kio, au rythme du téléchargement. Une lecture vide
/// marque la fin du fichier, une erreur de lecture termine le flux.
fn tranches(
    fichier: tokio::fs::File,
) -> impl futures_util::Stream<Item = std::io::Result<bytes::Bytes>> {
    use tokio::io::AsyncReadExt;
    futures_util::stream::unfold(Some(fichier), |etat| async move {
        let mut fichier = etat?;
        let mut tampon = vec![0u8; 64 * 1024];
        match fichier.read(&mut tampon).await {
            Ok(lus) => {
                tampon.truncate(lus);
                if tampon.is_empty() {
                    None
                } else {
                    Some((Ok(bytes::Bytes::from(tampon)), Some(fichier)))
                }
            }
            Err(panne) => Some((Err(panne), None)),
        }
    })
}
