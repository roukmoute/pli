//! Réglage du fournisseur OpenID Connect. Son secret client est scellé sous la clé du
//! serveur et n’est jamais renvoyé.
use std::net::IpAddr;

use axum::{
    Json,
    extract::{State, rejection::JsonRejection},
    http::StatusCode,
};
use serde::{Deserialize, Serialize};

use super::{Admin, base};
use crate::{
    http::{ApiError, api_error, unavailable},
    session::{
        federation::{self, Fournisseur},
        sceller_secret_client,
    },
};

/// Seule route vers laquelle un fournisseur renvoie le navigateur.
const RETOUR: &str = "/api/v1/federation/retour";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Reglage {
    emetteur: String,
    client: String,
    libelle: String,
    retour: String,
    creation: bool,
    /// Vide ou absent : le secret enregistré reste, pour le même émetteur et le même client.
    #[serde(default)]
    secret: Option<String>,
}

#[derive(Debug, PartialEq, Serialize)]
pub(super) struct Vue {
    fournisseur: Option<Fournisseur>,
}

fn invalide(code: &'static str, message: &'static str) -> ApiError {
    api_error(StatusCode::UNPROCESSABLE_ENTITY, code, message)
}

/// `https`, ou `http` vers une adresse de bouclage quand `bouclage` le permet.
fn adresse_permise(url: &str, bouclage: bool) -> Option<hyper::Uri> {
    let uri: hyper::Uri = url.parse().ok()?;
    let hote = uri.host()?.trim_start_matches('[').trim_end_matches(']');
    let local = hote == "localhost" || hote.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback());
    match uri.scheme_str()? {
        "https" => Some(uri),
        "http" if bouclage && local => Some(uri),
        _ => None,
    }
}

pub(super) fn valider(f: &Fournisseur, allow_test: bool) -> Result<(), ApiError> {
    if f.libelle.trim().is_empty() || f.libelle.chars().count() > 40 || f.client.trim().is_empty() {
        return Err(invalide(
            "reglage_invalide",
            "Le libellé (40 caractères au plus) et l’identifiant client sont requis.",
        ));
    }
    if adresse_permise(&f.emetteur, allow_test).is_none() {
        return Err(invalide(
            "emetteur_invalide",
            "L’émetteur doit être une adresse https.",
        ));
    }
    // Le navigateur suit l’adresse de retour : http n’y vaut que pour le bouclage.
    let retour = adresse_permise(&f.retour, true)
        .filter(|uri| uri.path() == RETOUR && uri.query().is_none());
    if retour.is_none() {
        return Err(invalide(
            "retour_invalide",
            "L’adresse de retour doit être l’adresse publique du webmail suivie de /api/v1/federation/retour.",
        ));
    }
    Ok(())
}

pub(super) async fn lire(State(admin): State<Admin>) -> Result<Json<Vue>, ApiError> {
    base(&admin, |db| {
        Ok(Vue {
            fournisseur: federation::fournisseur(&*db.reader()?)?,
        })
    })
    .await
    .map(Json)
}

pub(super) async fn regler(
    State(admin): State<Admin>,
    entree: Result<Json<Reglage>, JsonRejection>,
) -> Result<Json<Vue>, ApiError> {
    let Json(Reglage {
        emetteur,
        client,
        libelle,
        retour,
        creation,
        secret,
    }) = entree.map_err(|_| invalide("reglage_invalide", "Réglage du fournisseur illisible."))?;
    let f = Fournisseur {
        emetteur,
        client,
        libelle,
        retour,
        creation,
    };
    valider(&f, admin.config.allow_test)?;
    let cle = admin
        .cle
        .clone()
        .ok_or_else(|| unavailable("Clé du serveur absente"))?;
    if admin.federation.decouvrir(&f.emetteur).await.is_err() {
        return Err(invalide(
            "fournisseur_injoignable",
            "L’émetteur ne répond pas, ou sa découverte annonce un autre émetteur.",
        ));
    }
    let scelle = secret
        .filter(|s| !s.is_empty())
        .map(|s| sceller_secret_client(&cle, &f.emetteur, &f.client, s))
        .transpose()
        .map_err(unavailable)?;
    let vue = f.clone();
    let enregistre = base(&admin, move |db| {
        Ok(federation::enregistrer(&*db.writer()?, &f, scelle)?)
    })
    .await?;
    if !enregistre {
        return Err(invalide(
            "secret_requis",
            "Le secret client est requis pour un nouvel émetteur ou un nouvel identifiant client.",
        ));
    }
    Ok(Json(Vue {
        fournisseur: Some(vue),
    }))
}

pub(super) async fn retirer(State(admin): State<Admin>) -> Result<StatusCode, ApiError> {
    base(&admin, |db| Ok(federation::retirer(&*db.writer()?)?)).await?;
    Ok(StatusCode::NO_CONTENT)
}
