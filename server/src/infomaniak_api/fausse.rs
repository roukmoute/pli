//! Fausse API Infomaniak des filtres de boîte, servie sur une adresse de bouclage pour les
//! tests et la recette. Elle reprend les routes, les corps et les enveloppes
//! `result`/`data`/`error` de la documentation de developer.infomaniak.com. Elle connaît un
//! seul jeton et un seul Service Mail, et garde en mémoire les règles de chaque boîte, dans
//! leur ordre d’application. Une route de pilotage, absente de l’API réelle, retire ou rend
//! le droit « Gérer les règles » : sans lui, la lecture reste permise et toute écriture
//! répond 403.
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, MutexGuard},
};

use axum::{
    Json, Router,
    body::Bytes,
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode, header::AUTHORIZATION},
    response::{IntoResponse, Response},
    routing::{get, put},
};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json};

use super::{Action, Condition, Filtre};

const PROPRIETES: [&str; 8] = [
    "body",
    "cc",
    "from",
    "reply-to",
    "size",
    "subject",
    "to",
    "x-infomaniak-type",
];
const OPERATEURS: [&str; 17] = [
    "begin",
    "contains",
    "end",
    "is",
    "matches",
    "not begin",
    "not contains",
    "not end",
    "not is",
    "not matches",
    "not_begin",
    "not_contains",
    "not_end",
    "not_is",
    "not_matches",
    "over",
    "under",
];
const ACTIONS: [&str; 6] = ["copy", "discard", "flag_seen", "forward", "move", "stop"];
/// Actions qui exigent une cible : un dossier ou une adresse.
const CIBLEES: [&str; 3] = ["copy", "forward", "move"];

#[derive(Clone)]
pub struct FausseApi {
    etat: Arc<Mutex<Etat>>,
}

struct Etat {
    jeton: String,
    hebergement: i64,
    droit: bool,
    boites: HashMap<String, Vec<Filtre>>,
}

type Boite = Path<(i64, String)>;

impl FausseApi {
    pub fn new(jeton: &str, hebergement: i64) -> Self {
        Self {
            etat: Arc::new(Mutex::new(Etat {
                jeton: jeton.to_owned(),
                hebergement,
                droit: true,
                boites: HashMap::new(),
            })),
        }
    }

    pub fn router(&self) -> Router {
        Router::new()
            .route(
                "/1/mail_hostings/{hebergement}/mailboxes/{boite}/auth/filters",
                get(lister).post(ajouter).patch(modifier).delete(supprimer),
            )
            .route(
                "/1/mail_hostings/{hebergement}/mailboxes/{boite}/auth/filters/set_activation",
                put(activer),
            )
            .route(
                "/1/mail_hostings/{hebergement}/mailboxes/{boite}/auth/filters/reorder",
                put(reordonner),
            )
            .route("/pilotage/droit-regles", put(piloter))
            .with_state(self.clone())
    }

    fn etat(&self) -> MutexGuard<'_, Etat> {
        self.etat.lock().unwrap_or_else(|e| e.into_inner())
    }

    #[cfg(test)]
    pub(crate) fn filtres(&self, boite: &str) -> Vec<Filtre> {
        self.etat().boites.get(boite).cloned().unwrap_or_default()
    }

    #[cfg(test)]
    pub(crate) fn accorder(&self, droit: bool) {
        self.etat().droit = droit;
    }
}

/// Sert la fausse API sur cet écouteur jusqu’à l’arrêt de la tâche.
#[cfg(feature = "fausse-api")]
pub async fn servir(
    listener: tokio::net::TcpListener,
    jeton: &str,
    hebergement: i64,
) -> std::io::Result<()> {
    axum::serve(listener, FausseApi::new(jeton, hebergement).router()).await
}

/// Un refus au format de l’API : statut, code et description.
struct Rejet(StatusCode, &'static str, &'static str);

const NON_AUTORISE: Rejet = Rejet(
    StatusCode::UNAUTHORIZED,
    "not_authorized",
    "Authorization required",
);
const INTERDIT: Rejet = Rejet(StatusCode::FORBIDDEN, "forbidden", "Access forbidden");
const INTROUVABLE: Rejet = Rejet(
    StatusCode::NOT_FOUND,
    "object_not_found",
    "Object not found",
);
const INVALIDE: Rejet = Rejet(
    StatusCode::UNPROCESSABLE_ENTITY,
    "validation_failed",
    "Validation failed",
);

impl IntoResponse for Rejet {
    fn into_response(self) -> Response {
        let Rejet(statut, code, description) = self;
        let corps = json!({
            "result": "error",
            "error": { "code": code, "description": description },
        });
        (statut, Json(corps)).into_response()
    }
}

fn succes(statut: StatusCode, data: Value) -> Response {
    (statut, Json(json!({ "result": "success", "data": data }))).into_response()
}

/// Une écriture accordée : l’API répond `true`, que Pli n’exploite pas.
fn fait(statut: StatusCode) -> Response {
    succes(statut, json!(true))
}

impl Etat {
    /// Le jeton, le Service Mail puis, pour une écriture, le droit « Gérer les règles ».
    fn autoriser(
        &mut self,
        entetes: &HeaderMap,
        hebergement: i64,
        boite: String,
        ecriture: bool,
    ) -> Result<&mut Vec<Filtre>, Rejet> {
        let attendu = format!("Bearer {}", self.jeton);
        if entetes.get(AUTHORIZATION).and_then(|v| v.to_str().ok()) != Some(attendu.as_str()) {
            return Err(NON_AUTORISE);
        }
        if hebergement != self.hebergement {
            return Err(INTROUVABLE);
        }
        if ecriture && !self.droit {
            return Err(INTERDIT);
        }
        Ok(self.boites.entry(boite).or_default())
    }
}

fn lire<T: DeserializeOwned>(corps: &Bytes) -> Result<T, Rejet> {
    serde_json::from_slice(corps).map_err(|_| INVALIDE)
}

/// Une règle valable : un nom, des champs, comparaisons et actions connus, une cible pour
/// chaque action qui en demande une.
fn valable(filtre: &Filtre) -> bool {
    !filtre.name.trim().is_empty()
        && filtre.conditions.iter().all(|c| {
            PROPRIETES.contains(&c.property.as_str()) && OPERATEURS.contains(&c.operator.as_str())
        })
        && filtre.actions.iter().all(|a| {
            ACTIONS.contains(&a.kind.as_str())
                && (!CIBLEES.contains(&a.kind.as_str())
                    || a.value.as_deref().is_some_and(|v| !v.trim().is_empty()))
        })
}

fn position(filtres: &[Filtre], nom: &str) -> Result<usize, Rejet> {
    filtres
        .iter()
        .position(|f| f.name == nom)
        .ok_or(INTROUVABLE)
}

async fn lister(
    State(api): State<FausseApi>,
    Path((hebergement, boite)): Boite,
    entetes: HeaderMap,
) -> Response {
    let mut etat = api.etat();
    match etat.autoriser(&entetes, hebergement, boite, false) {
        Ok(filtres) => succes(
            StatusCode::OK,
            json!({
                "prevent_script": false,
                "use_scripts": false,
                "scripts": [],
                "filters": filtres,
                "script": "",
                "templates": [],
            }),
        ),
        Err(refus) => refus.into_response(),
    }
}

#[derive(Deserialize)]
struct Nouveau {
    name: String,
    is_enabled: bool,
    has_all_of: bool,
    #[serde(default)]
    conditions: Vec<Condition>,
    #[serde(default)]
    actions: Vec<Action>,
}

async fn ajouter(
    State(api): State<FausseApi>,
    Path((hebergement, boite)): Boite,
    entetes: HeaderMap,
    corps: Bytes,
) -> Response {
    let mut etat = api.etat();
    let ajout = || -> Result<Response, Rejet> {
        let filtres = etat.autoriser(&entetes, hebergement, boite, true)?;
        let nouveau: Nouveau = lire(&corps)?;
        let filtre = Filtre {
            name: nouveau.name,
            is_enabled: nouveau.is_enabled,
            has_all_of: nouveau.has_all_of,
            conditions: nouveau.conditions,
            actions: nouveau.actions,
        };
        if !valable(&filtre) || filtres.iter().any(|f| f.name == filtre.name) {
            return Err(INVALIDE);
        }
        filtres.push(filtre);
        Ok(fait(StatusCode::CREATED))
    };
    ajout().unwrap_or_else(IntoResponse::into_response)
}

#[derive(Deserialize)]
struct Modification {
    old_name: String,
    name: String,
    is_enabled: bool,
    has_all_of: bool,
    conditions: Option<Vec<Condition>>,
    actions: Option<Vec<Action>>,
}

async fn modifier(
    State(api): State<FausseApi>,
    Path((hebergement, boite)): Boite,
    entetes: HeaderMap,
    corps: Bytes,
) -> Response {
    let mut etat = api.etat();
    let modification = || -> Result<Response, Rejet> {
        let filtres = etat.autoriser(&entetes, hebergement, boite, true)?;
        let demande: Modification = lire(&corps)?;
        let rang = position(filtres, &demande.old_name)?;
        let ancien = &filtres[rang];
        let filtre = Filtre {
            name: demande.name,
            is_enabled: demande.is_enabled,
            has_all_of: demande.has_all_of,
            conditions: demande
                .conditions
                .unwrap_or_else(|| ancien.conditions.clone()),
            actions: demande.actions.unwrap_or_else(|| ancien.actions.clone()),
        };
        let homonyme = filtres
            .iter()
            .enumerate()
            .any(|(autre, f)| autre != rang && f.name == filtre.name);
        if !valable(&filtre) || homonyme {
            return Err(INVALIDE);
        }
        filtres[rang] = filtre;
        Ok(fait(StatusCode::OK))
    };
    modification().unwrap_or_else(IntoResponse::into_response)
}

#[derive(Deserialize)]
struct Activation {
    name: String,
    is_enabled: bool,
}

async fn activer(
    State(api): State<FausseApi>,
    Path((hebergement, boite)): Boite,
    entetes: HeaderMap,
    corps: Bytes,
) -> Response {
    let mut etat = api.etat();
    let activation = || -> Result<Response, Rejet> {
        let filtres = etat.autoriser(&entetes, hebergement, boite, true)?;
        let demande: Activation = lire(&corps)?;
        let rang = position(filtres, &demande.name)?;
        filtres[rang].is_enabled = demande.is_enabled;
        Ok(fait(StatusCode::OK))
    };
    activation().unwrap_or_else(IntoResponse::into_response)
}

#[derive(Deserialize)]
struct Nom {
    name: String,
}

async fn supprimer(
    State(api): State<FausseApi>,
    Path((hebergement, boite)): Boite,
    entetes: HeaderMap,
    Query(nom): Query<Nom>,
) -> Response {
    let mut etat = api.etat();
    let suppression = || -> Result<Response, Rejet> {
        let filtres = etat.autoriser(&entetes, hebergement, boite, true)?;
        let rang = position(filtres, &nom.name)?;
        filtres.remove(rang);
        Ok(fait(StatusCode::OK))
    };
    suppression().unwrap_or_else(IntoResponse::into_response)
}

#[derive(Deserialize)]
struct Ordre {
    order: Vec<String>,
}

async fn reordonner(
    State(api): State<FausseApi>,
    Path((hebergement, boite)): Boite,
    entetes: HeaderMap,
    corps: Bytes,
) -> Response {
    let mut etat = api.etat();
    let rangement = || -> Result<Response, Rejet> {
        let filtres = etat.autoriser(&entetes, hebergement, boite, true)?;
        let demande: Ordre = lire(&corps)?;
        let mut ranges: Vec<Filtre> = Vec::with_capacity(filtres.len());
        for nom in &demande.order {
            let filtre = filtres.iter().find(|f| &f.name == nom).ok_or(INVALIDE)?;
            if ranges.iter().any(|r| &r.name == nom) {
                return Err(INVALIDE);
            }
            ranges.push(filtre.clone());
        }
        // Chaque règle figure une fois dans l’ordre demandé.
        if ranges.len() != filtres.len() {
            return Err(INVALIDE);
        }
        *filtres = ranges;
        Ok(fait(StatusCode::OK))
    };
    rangement().unwrap_or_else(IntoResponse::into_response)
}

#[derive(Deserialize)]
struct Pilotage {
    accorde: bool,
}

async fn piloter(State(api): State<FausseApi>, Json(pilotage): Json<Pilotage>) -> StatusCode {
    api.etat().droit = pilotage.accorde;
    StatusCode::NO_CONTENT
}
