//! kDrive de la fausse API : un seul kDrive et son arborescence fixe. Une route de pilotage,
//! absente de l’API réelle, révoque le jeton (401 partout) ou met le service en panne (503).
//! Le téléchargement répond par une redirection vers un stockage qui ne demande pas de
//! jeton. Une page de dossier rend au plus deux éléments, pour exercer le curseur.
use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::{Value, json};

use super::{Etat, FausseApi, INTROUVABLE, NON_AUTORISE, Rejet, succes};

/// Le seul kDrive de la fausse API.
pub(crate) const DRIVE: i64 = 777;
const NOM: &str = "kDrive de la recette";
/// Éléments rendus au plus par page.
const PAGE: usize = 2;

const INDISPONIBLE: Rejet = Rejet(
    StatusCode::SERVICE_UNAVAILABLE,
    "service_unavailable",
    "Service unavailable",
);

/// Un dossier ou un fichier, sous son parent.
pub(crate) struct Element {
    id: i64,
    parent: i64,
    nom: &'static str,
    dossier: bool,
    media: &'static str,
    analyse: &'static str,
    contenu: Vec<u8>,
}

/// Le contenu du devis : un PDF fictif de quelques kilo-octets.
pub(crate) fn devis() -> Vec<u8> {
    let mut octets = b"%PDF-1.4\n".to_vec();
    for _ in 0..12 {
        octets.extend(0..=255u8);
    }
    octets.extend_from_slice(b"\n%%EOF\n");
    octets
}

pub(crate) struct KdriveFaux {
    revoque: bool,
    panne: bool,
    elements: Vec<Element>,
    /// Téléchargements servis par le stockage.
    pub(crate) telechargements: usize,
}

impl Default for KdriveFaux {
    fn default() -> Self {
        let dossier = |id, parent, nom| Element {
            id,
            parent,
            nom,
            dossier: true,
            media: "",
            analyse: "",
            contenu: Vec::new(),
        };
        let fichier = |id, parent, nom, media, analyse, contenu| Element {
            id,
            parent,
            nom,
            dossier: false,
            media,
            analyse,
            contenu,
        };
        Self {
            revoque: false,
            panne: false,
            telechargements: 0,
            elements: vec![
                dossier(1, 0, "Racine"),
                dossier(2, 1, "Documents"),
                dossier(3, 1, "Archives"),
                fichier(
                    4,
                    1,
                    "notes.txt",
                    "text/plain",
                    "clean",
                    b"Notes du lundi.\n".to_vec(),
                ),
                fichier(
                    5,
                    2,
                    "devis-kdrive.pdf",
                    "application/pdf",
                    "clean",
                    devis(),
                ),
                fichier(
                    6,
                    2,
                    "outil.exe",
                    "application/octet-stream",
                    "infected",
                    b"MZ".to_vec(),
                ),
                fichier(7, 2, "plan.txt", "text/plain", "clean", b"Plan.\n".to_vec()),
            ],
        }
    }
}

impl Element {
    fn json(&self) -> Value {
        let mut element = json!({
            "id": self.id,
            "name": self.nom,
            "type": if self.dossier { "dir" } else { "file" },
            "status": "ok",
            "drive_id": DRIVE,
            "parent_id": self.parent,
        });
        if !self.dossier {
            element["size"] = json!(self.contenu.len());
            element["mime_type"] = json!(self.media);
            element["scan_status"] = json!(self.analyse);
        }
        element
    }
}

impl Etat {
    /// Le jeton, l’état du service, puis le kDrive demandé.
    fn kdrive(&mut self, entetes: &HeaderMap, drive: i64) -> Result<&mut KdriveFaux, Rejet> {
        let attendu = format!("Bearer {}", self.jeton);
        let presente = entetes
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok());
        if presente != Some(attendu.as_str()) || self.kdrive.revoque {
            return Err(NON_AUTORISE);
        }
        if self.kdrive.panne {
            return Err(INDISPONIBLE);
        }
        if drive != DRIVE {
            return Err(INTROUVABLE);
        }
        Ok(&mut self.kdrive)
    }
}

impl KdriveFaux {
    fn element(&self, id: i64) -> Result<&Element, Rejet> {
        self.elements.iter().find(|e| e.id == id).ok_or(INTROUVABLE)
    }
}

pub(crate) async fn drive(
    State(api): State<FausseApi>,
    Path(drive): Path<i64>,
    entetes: HeaderMap,
) -> Response {
    let mut etat = api.etat();
    match etat.kdrive(&entetes, drive) {
        Ok(_) => succes(StatusCode::OK, json!({ "id": DRIVE, "name": NOM })),
        Err(refus) => refus.into_response(),
    }
}

#[derive(Deserialize)]
pub(crate) struct Curseur {
    cursor: Option<String>,
}

/// Les enfants d’un dossier, dossiers d’abord puis par nom, deux par page.
pub(crate) async fn enfants(
    State(api): State<FausseApi>,
    Path((drive, dossier)): Path<(i64, i64)>,
    Query(curseur): Query<Curseur>,
    entetes: HeaderMap,
) -> Response {
    let mut etat = api.etat();
    let mut liste = || -> Result<Response, Rejet> {
        let kdrive = etat.kdrive(&entetes, drive)?;
        if !kdrive.element(dossier)?.dossier {
            return Err(INTROUVABLE);
        }
        let mut enfants: Vec<&Element> = kdrive
            .elements
            .iter()
            .filter(|e| e.parent == dossier && e.id != dossier)
            .collect();
        enfants.sort_by_key(|e| (!e.dossier, e.nom));
        let debut = match curseur.cursor.as_deref() {
            None => 0,
            Some(curseur) => curseur
                .strip_prefix('p')
                .and_then(|n| n.parse().ok())
                .ok_or(INTROUVABLE)?,
        };
        let page: Vec<Value> = enfants
            .iter()
            .skip(debut)
            .take(PAGE)
            .map(|e| e.json())
            .collect();
        let suite = debut + PAGE;
        let corps = json!({
            "result": "success",
            "data": page,
            "cursor": format!("p{suite}"),
            "has_more": suite < enfants.len(),
            "response_at": 0,
        });
        Ok((StatusCode::OK, Json(corps)).into_response())
    };
    liste().unwrap_or_else(IntoResponse::into_response)
}

pub(crate) async fn element(
    State(api): State<FausseApi>,
    Path((drive, id)): Path<(i64, i64)>,
    entetes: HeaderMap,
) -> Response {
    let mut etat = api.etat();
    let mut lecture = || -> Result<Response, Rejet> {
        let kdrive = etat.kdrive(&entetes, drive)?;
        Ok(succes(StatusCode::OK, kdrive.element(id)?.json()))
    };
    lecture().unwrap_or_else(IntoResponse::into_response)
}

/// Le téléchargement renvoie vers le stockage du fichier.
pub(crate) async fn telechargement(
    State(api): State<FausseApi>,
    Path((drive, id)): Path<(i64, i64)>,
    entetes: HeaderMap,
) -> Response {
    let mut etat = api.etat();
    let mut renvoi = || -> Result<Response, Rejet> {
        let kdrive = etat.kdrive(&entetes, drive)?;
        if kdrive.element(id)?.dossier {
            return Err(INTROUVABLE);
        }
        let lieu = format!("/stockage-kdrive/{id}?signature=fausse");
        Ok((StatusCode::FOUND, [(header::LOCATION, lieu)]).into_response())
    };
    renvoi().unwrap_or_else(IntoResponse::into_response)
}

#[derive(Deserialize)]
pub(crate) struct Signature {
    signature: Option<String>,
}

/// Le stockage sert le contenu à qui porte la signature de la redirection.
pub(crate) async fn stockage(
    State(api): State<FausseApi>,
    Path(id): Path<i64>,
    Query(signature): Query<Signature>,
) -> Response {
    let mut etat = api.etat();
    if signature.signature.as_deref() != Some("fausse") {
        return StatusCode::FORBIDDEN.into_response();
    }
    let kdrive = &mut etat.kdrive;
    let Ok(element) = kdrive.element(id) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let reponse = (
        [(header::CONTENT_TYPE, element.media)],
        element.contenu.clone(),
    )
        .into_response();
    kdrive.telechargements += 1;
    reponse
}

#[derive(Deserialize)]
pub(crate) struct Pilotage {
    revoque: Option<bool>,
    panne: Option<bool>,
}

/// Révoque ou rend le jeton, met en panne ou rétablit le service.
pub(crate) async fn piloter(
    State(api): State<FausseApi>,
    Json(pilotage): Json<Pilotage>,
) -> StatusCode {
    let mut etat = api.etat();
    if let Some(revoque) = pilotage.revoque {
        etat.kdrive.revoque = revoque;
    }
    if let Some(panne) = pilotage.panne {
        etat.kdrive.panne = panne;
    }
    StatusCode::NO_CONTENT
}
