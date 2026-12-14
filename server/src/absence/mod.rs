//! Réponse d’absence et redirection du compte actif. Infomaniak les applique à la
//! réception, navigateur fermé ; Pli les règle par l’API de la boîte, avec le jeton confié
//! depuis l’écran des règles. Les deux fonctions sont indépendantes : chacune a ses routes,
//! son droit chez l’hébergeur et ses refus. Après chaque écriture, accordée ou refusée, Pli
//! relit le réglage chez l’hébergeur : la réponse porte l’état relu, jamais l’état demandé.
#[cfg(test)]
mod tests;

use std::sync::Arc;

use axum::{
    Extension, Json, Router,
    extract::{State, rejection::JsonRejection},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::get,
};
use ring::aead::LessSafeKey;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    db::Database,
    http::{ApiError, api_error},
    infomaniak_api::{Absence, AdresseValidee, Api, Boite, Refus, Repondeur},
    regles::{ACCES_ABSENT, Explication, acces_confie, explication, nom_de_boite},
    session::CompteAuthentifie,
};

/// Nom du modèle de réponse que Pli crée quand la boîte n’en a aucun à réutiliser.
const NOM_PLI: &str = "Absence (Pli)";
/// Longueur maximale du texte d’une réponse, en caractères.
const MESSAGE_MAX: usize = 65_536;
/// Nombre maximal d’adresses d’une redirection.
const DESTINATIONS_MAX: usize = 100;
/// Longueur maximale d’une adresse, en octets.
const ADRESSE_MAX: usize = 254;

pub(crate) struct Absences {
    api: Api,
    cle: Option<LessSafeKey>,
}

impl Absences {
    pub(crate) fn new(api: Api, cle: Option<LessSafeKey>) -> Self {
        Self { api, cle }
    }
}

pub(crate) fn router(absences: Absences) -> Router<Arc<Database>> {
    Router::new()
        .route(
            "/v1/auto-reply",
            get(lire_reponse)
                .put(regler_reponse)
                .delete(arreter_reponse),
        )
        .route(
            "/v1/forwarding",
            get(lire_redirection)
                .put(regler_redirection)
                .delete(arreter_redirection),
        )
        .layer(Extension(Arc::new(absences)))
}

/// La fonction que règle une requête.
#[derive(Clone, Copy)]
enum Fonction {
    Reponse,
    Redirection,
}

/// Une écriture demandée à l’hébergeur.
enum Ecriture {
    Repondre(Absence),
    NePlusRepondre,
    Rediriger { adresses: Vec<String>, garder: bool },
    NePlusRediriger,
}

impl Fonction {
    /// La clé du réglage relu dans la réponse.
    fn cle(self) -> &'static str {
        match self {
            Self::Reponse => "reponse",
            Self::Redirection => "redirection",
        }
    }

    /// Le refus de l’hébergeur, nommé pour cette fonction : son droit et son réglage.
    fn explication(self, refus: Refus) -> Explication {
        match (refus, self) {
            (Refus::Droit, Self::Reponse) => (
                StatusCode::FORBIDDEN,
                "droit_manquant",
                "Infomaniak refuse la réponse d’absence : le droit « Gérer les répondeurs » manque sur cette adresse.",
            ),
            (Refus::Droit, Self::Redirection) => (
                StatusCode::FORBIDDEN,
                "droit_manquant",
                "Infomaniak refuse la redirection : le droit « Gérer les redirections » manque sur cette adresse.",
            ),
            (Refus::Regle, _) => (
                StatusCode::UNPROCESSABLE_ENTITY,
                "reglage_refuse",
                "Infomaniak refuse ce réglage.",
            ),
            (Refus::Introuvable, _) => (
                StatusCode::CONFLICT,
                "introuvable",
                "Infomaniak ne trouve pas ce Service Mail, cette adresse ou son adresse d’envoi.",
            ),
            (autre, _) => explication(autre),
        }
    }
}

/// L’état d’une fonction : un jeton confié ou non, une relecture réussie ou non, et le
/// réglage relu, nul quand il n’y en a pas d’actif ou que la relecture a échoué.
fn etat(fonction: Fonction, acces: bool, relu: Option<Value>) -> Value {
    let mut etat = json!({ "acces": acces, "relu": relu.is_some() });
    etat[fonction.cle()] = relu.unwrap_or(Value::Null);
    etat
}

fn repondre(etat: Value, refus: Option<Explication>) -> Response {
    let Some((statut, code, message)) = refus else {
        return Json(etat).into_response();
    };
    // Le code seulement : ni jeton, ni adresse, ni texte de réponse.
    tracing::warn!(code, "Absence ou redirection refusée");
    let mut corps = etat;
    corps["code"] = json!(code);
    corps["message"] = json!(message);
    (statut, Json(corps)).into_response()
}

/// L’adresse d’envoi de la réponse : celle du compte, sinon l’adresse propre de la boîte.
fn expediteur(validees: &[AdresseValidee], adresse: &str) -> Option<i64> {
    validees
        .iter()
        .find(|a| a.email.eq_ignore_ascii_case(adresse))
        .or_else(|| validees.iter().find(|a| a.is_account))
        .map(|a| a.id)
}

/// Active la réponse : le modèle actif garde la main, sinon celui que Pli a créé, sinon un
/// nouveau, envoyé depuis l’adresse du compte.
async fn repondre_absent(boite: &Boite<'_>, absence: &Absence, adresse: &str) -> Result<(), Refus> {
    let modeles = boite.repondeurs().await?;
    let reutilise = modeles
        .iter()
        .find(|m| m.is_active)
        .or_else(|| modeles.iter().find(|m| m.name == NOM_PLI));
    let id = match reutilise {
        Some(modele) => modele.id,
        None => {
            let validees = match modeles.iter().find(|m| !m.valid_emails.is_empty()) {
                Some(modele) => modele.valid_emails.clone(),
                None => boite.adresses_validees().await?,
            };
            let depuis = expediteur(&validees, adresse).ok_or(Refus::Introuvable)?;
            boite.creer_repondeur(NOM_PLI, absence, depuis).await?
        }
    };
    boite.activer_repondeur(id, absence).await
}

/// Désactive chaque modèle actif.
async fn ne_plus_repondre(boite: &Boite<'_>) -> Result<(), Refus> {
    for modele in boite.repondeurs().await?.iter().filter(|m| m.is_active) {
        boite.desactiver_repondeur(modele.id).await?;
    }
    Ok(())
}

/// La réponse active, telle que l’écran la montre.
fn reponse_active(modeles: &[Repondeur]) -> Option<Value> {
    modeles.iter().find(|m| m.is_active).map(|m| {
        json!({
            "nom": m.name,
            "message": m.message,
            "debut": m.started_at,
            "fin": m.ended_at,
        })
    })
}

/// Relit la fonction chez l’hébergeur : son réglage actif, ou nul.
async fn relire(boite: &Boite<'_>, fonction: Fonction) -> Result<Value, Refus> {
    let actif = match fonction {
        Fonction::Reponse => reponse_active(&boite.repondeurs().await?),
        Fonction::Redirection => {
            let lue = boite.redirection().await?;
            let adresses: Vec<String> = lue.adresses.into_iter().map(|c| c.email).collect();
            (lue.is_enabled && !adresses.is_empty())
                .then(|| json!({ "adresses": adresses, "garder_copie": !lue.has_dont_deliver }))
        }
    };
    Ok(json!(actif))
}

impl Absences {
    /// Fait l’écriture éventuelle, relit la fonction chez l’hébergeur et répond l’état relu.
    async fn operer(
        &self,
        db: Arc<Database>,
        compte: CompteAuthentifie,
        fonction: Fonction,
        ecriture: Option<Ecriture>,
    ) -> Result<Response, ApiError> {
        let Some((hebergement, jeton)) =
            acces_confie(db, self.cle.as_ref(), compte.account_id).await?
        else {
            let refus = ecriture.is_some().then_some(ACCES_ABSENT);
            return Ok(repondre(etat(fonction, false, None), refus));
        };
        let adresse = compte.address.as_str();
        let boite = self.api.boite(hebergement, nom_de_boite(adresse), &jeton);
        let issue = match ecriture {
            None => Ok(()),
            Some(Ecriture::Repondre(absence)) => repondre_absent(&boite, &absence, adresse).await,
            Some(Ecriture::NePlusRepondre) => ne_plus_repondre(&boite).await,
            Some(Ecriture::Rediriger { adresses, garder }) => {
                boite.rediriger(&adresses, garder).await
            }
            Some(Ecriture::NePlusRediriger) => boite.arreter_redirection().await,
        };
        let relu = relire(&boite, fonction).await;
        let refus = issue.err().or_else(|| relu.as_ref().err().copied());
        Ok(repondre(
            etat(fonction, true, relu.ok()),
            refus.map(|r| fonction.explication(r)),
        ))
    }
}

fn requete_invalide(message: &'static str) -> Result<Response, ApiError> {
    Err(api_error(
        StatusCode::UNPROCESSABLE_ENTITY,
        "requete_invalide",
        message,
    ))
}

async fn lire_reponse(
    State(db): State<Arc<Database>>,
    Extension(absences): Extension<Arc<Absences>>,
    compte: CompteAuthentifie,
) -> Result<Response, ApiError> {
    absences.operer(db, compte, Fonction::Reponse, None).await
}

#[derive(Deserialize)]
struct DemandeReponse {
    message: String,
    #[serde(default)]
    debut: Option<i64>,
    #[serde(default)]
    fin: Option<i64>,
}

/// Un texte, et une période dont le début précède la fin quand les deux sont connus.
fn absence_valable(demande: &DemandeReponse) -> bool {
    let texte = demande.message.trim();
    !texte.is_empty()
        && texte.chars().count() <= MESSAGE_MAX
        && [demande.debut, demande.fin]
            .into_iter()
            .flatten()
            .all(|borne| borne >= 0)
        && demande
            .debut
            .zip(demande.fin)
            .is_none_or(|(debut, fin)| debut < fin)
}

async fn regler_reponse(
    State(db): State<Arc<Database>>,
    Extension(absences): Extension<Arc<Absences>>,
    compte: CompteAuthentifie,
    corps: Result<Json<DemandeReponse>, JsonRejection>,
) -> Result<Response, ApiError> {
    let Ok(Json(demande)) = corps else {
        return requete_invalide("Réponse d’absence illisible.");
    };
    if !absence_valable(&demande) {
        return requete_invalide(
            "La réponse demande un texte de 65 536 caractères au plus, et une fin après son début.",
        );
    }
    let absence = Absence {
        message: demande.message.trim().to_owned(),
        debut: demande.debut,
        fin: demande.fin,
    };
    let ecriture = Some(Ecriture::Repondre(absence));
    absences
        .operer(db, compte, Fonction::Reponse, ecriture)
        .await
}

async fn arreter_reponse(
    State(db): State<Arc<Database>>,
    Extension(absences): Extension<Arc<Absences>>,
    compte: CompteAuthentifie,
) -> Result<Response, ApiError> {
    let ecriture = Some(Ecriture::NePlusRepondre);
    absences
        .operer(db, compte, Fonction::Reponse, ecriture)
        .await
}

async fn lire_redirection(
    State(db): State<Arc<Database>>,
    Extension(absences): Extension<Arc<Absences>>,
    compte: CompteAuthentifie,
) -> Result<Response, ApiError> {
    absences
        .operer(db, compte, Fonction::Redirection, None)
        .await
}

#[derive(Deserialize)]
struct DemandeRedirection {
    adresses: Vec<String>,
    garder_copie: bool,
}

/// Une adresse plausible : une partie locale, un domaine, aucun blanc, et pas celle de la
/// boîte, que la redirection ferait boucler.
fn destination_valable(adresse: &str, boite: &str) -> bool {
    adresse.len() <= ADRESSE_MAX
        && adresse
            .split_once('@')
            .is_some_and(|(local, domaine)| !local.is_empty() && domaine.contains('.'))
        && !adresse.chars().any(|c| c.is_whitespace() || c.is_control())
        && !adresse.eq_ignore_ascii_case(boite)
}

async fn regler_redirection(
    State(db): State<Arc<Database>>,
    Extension(absences): Extension<Arc<Absences>>,
    compte: CompteAuthentifie,
    corps: Result<Json<DemandeRedirection>, JsonRejection>,
) -> Result<Response, ApiError> {
    let Ok(Json(demande)) = corps else {
        return requete_invalide("Redirection illisible.");
    };
    let mut adresses: Vec<String> = Vec::new();
    for adresse in demande.adresses.iter().map(|a| a.trim()) {
        if !adresses.iter().any(|a| a.eq_ignore_ascii_case(adresse)) {
            adresses.push(adresse.to_owned());
        }
    }
    if adresses.is_empty()
        || adresses.len() > DESTINATIONS_MAX
        || !adresses
            .iter()
            .all(|a| destination_valable(a, &compte.address))
    {
        return requete_invalide(
            "La redirection demande de une à cent adresses valables, autres que celle de la boîte.",
        );
    }
    let ecriture = Some(Ecriture::Rediriger {
        adresses,
        garder: demande.garder_copie,
    });
    absences
        .operer(db, compte, Fonction::Redirection, ecriture)
        .await
}

async fn arreter_redirection(
    State(db): State<Arc<Database>>,
    Extension(absences): Extension<Arc<Absences>>,
    compte: CompteAuthentifie,
) -> Result<Response, ApiError> {
    let ecriture = Some(Ecriture::NePlusRediriger);
    absences
        .operer(db, compte, Fonction::Redirection, ecriture)
        .await
}
