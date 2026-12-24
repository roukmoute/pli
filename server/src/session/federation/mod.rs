//! Connexion fédérée OpenID Connect. Le flux « code d’autorisation » avec PKCE ouvre la
//! session du webmail ; il ne remplace aucun secret de messagerie : chaque boîte garde le
//! sien et la messagerie peut le refuser sans bloquer les autres boîtes.
mod client;
mod stockage;

use std::{sync::Arc, time::Duration};

use axum::{
    Json, Router,
    extract::{Query, State},
    http::{
        HeaderMap, StatusCode,
        header::{LOCATION, SET_COOKIE},
    },
    response::{AppendHeaders, IntoResponse, Response},
    routing::{delete, get},
};
use ring::digest::{SHA256, digest};
use serde::Deserialize;
use subtle::ConstantTimeEq;

use super::{Sessions, Token, cookie_token, database, store, valeur_cookie};
use crate::{
    db::Database,
    http::{ApiError, api_error},
};
pub(crate) use client::{Echec, Http};
pub(crate) use stockage::{Fournisseur, enregistrer, fournisseur, retirer};
use stockage::{Identite, Lien, Rattachement, Reglage};

/// Cookie de l’autorisation en cours. `SameSite=Lax` : le navigateur doit l’envoyer au
/// retour du fournisseur, une navigation venue d’un autre site.
const TENTATIVE: &str = "__Host-pli_federation";
/// Cookie d’une identité reconnue qui attend sa première boîte.
const ATTENTE: &str = "__Host-pli_rattachement";
/// Durée, en secondes, d’une autorisation en cours et d’une identité en attente.
const DUREE: u32 = 600;
/// Au-delà, la vérification des boîtes n’empêche plus l’ouverture de la session.
const VERIFICATION: Duration = Duration::from_secs(10);

pub(super) fn router(sessions: Arc<Sessions>) -> Router<Arc<Database>> {
    Router::new()
        .route("/v1/federation", get(annonce))
        .route("/v1/federation/debut", get(debut))
        .route("/v1/federation/retour", get(retour))
        .route("/v1/federation/attente", delete(abandonner))
        .route("/v1/federation/identite", delete(detacher))
        .with_state(sessions)
}

pub(super) fn cookie_nomme(nom: &str, valeur: &str, duree: Option<u32>, lax: bool) -> String {
    let duree = duree.map(|s| format!("; Max-Age={s}")).unwrap_or_default();
    let site = if lax { "Lax" } else { "Strict" };
    format!("{nom}={valeur}; Path=/; Secure; HttpOnly; SameSite={site}{duree}")
}

/// Ce qui empêche la connexion, annoncé à la page par le paramètre `federation`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum Issue {
    /// Retour falsifié, rejoué, échu, ou jeton d’identité invalide.
    Refusee,
    /// La politique refuse une identité inconnue.
    Inconnue,
    /// La personne a renoncé chez le fournisseur.
    Annulee,
    /// Fournisseur injoignable, absent ou mal réglé.
    Indisponible,
    /// L’identité ouvre déjà un autre profil.
    DejaLiee,
}

impl Issue {
    fn code(self) -> &'static str {
        match self {
            Self::Refusee => "refusee",
            Self::Inconnue => "inconnue",
            Self::Annulee => "annulee",
            Self::Indisponible => "indisponible",
            Self::DejaLiee => "deja_liee",
        }
    }
}

/// Le navigateur repart vers `page`, avec l’issue de la connexion s’il y en a une.
fn rediriger(page: &str, issue: Option<&str>, cookies: Vec<String>) -> Response {
    let cible = match issue {
        Some(code) => format!("{page}?federation={code}"),
        None => page.to_owned(),
    };
    let cookies = cookies.into_iter().map(|c| (SET_COOKIE, c));
    (
        StatusCode::SEE_OTHER,
        [(LOCATION, cible)],
        AppendHeaders(cookies),
    )
        .into_response()
}

fn hacher(valeur: &str) -> ring::digest::Digest {
    digest(&SHA256, valeur.as_bytes())
}

fn attente(headers: &HeaderMap) -> Option<Token> {
    valeur_cookie(headers, ATTENTE).and_then(Token::parse)
}

async fn reglage(s: &Sessions) -> Result<Reglage, Issue> {
    let cle = s.config.key.clone().ok_or(Issue::Indisponible)?;
    database(&s.db, move |db| stockage::reglage(&*db.reader()?, &cle))
        .await
        .ok()
        .flatten()
        .ok_or(Issue::Indisponible)
}

async fn annonce(
    State(s): State<Arc<Sessions>>,
    headers: HeaderMap,
) -> Result<Json<stockage::Annonce>, ApiError> {
    let attente = attente(&headers).map(|jeton| jeton.hash());
    let session = cookie_token(&headers).map(|jeton| jeton.hash());
    database(&s.db, move |db| {
        Ok(stockage::annonce(
            &*db.reader()?,
            attente.as_ref(),
            session.as_ref(),
        )?)
    })
    .await
    .map(Json)
}

#[derive(Deserialize)]
struct Demande {
    confiance: Option<String>,
    rattacher: Option<String>,
}

fn coche(valeur: &Option<String>) -> bool {
    valeur.as_deref() == Some("1")
}

async fn debut(
    State(s): State<Arc<Sessions>>,
    headers: HeaderMap,
    Query(demande): Query<Demande>,
) -> Response {
    let rattacher = coche(&demande.rattacher);
    match commencer(&s, &headers, coche(&demande.confiance), rattacher).await {
        Ok((url, state)) => (
            StatusCode::SEE_OTHER,
            [
                (LOCATION, url),
                (
                    SET_COOKIE,
                    cookie_nomme(TENTATIVE, &state, Some(DUREE), true),
                ),
            ],
        )
            .into_response(),
        Err(issue) => rediriger(page(rattacher), Some(issue.code()), Vec::new()),
    }
}

fn page(rattacher: bool) -> &'static str {
    if rattacher { "/reglages" } else { "/" }
}

async fn commencer(
    s: &Sessions,
    headers: &HeaderMap,
    confiance: bool,
    rattacher: bool,
) -> Result<(String, String), Issue> {
    let session = match rattacher {
        // Seule une session de gestion lie une identité au profil entier.
        true => Some(session_de_gestion(s, headers).await?),
        false => None,
    };
    let reglage = reglage(s).await?;
    let metadonnees = s
        .federation
        .decouvrir(&reglage.emetteur)
        .await
        .map_err(|_| Issue::Indisponible)?;
    let autorisation = client::autoriser(metadonnees, &reglage).map_err(|_| Issue::Indisponible)?;
    let state = hacher(&autorisation.state);
    let (url, valeur) = (autorisation.url.clone(), autorisation.state.clone());
    database(&s.db, move |db| {
        Ok(stockage::commencer(
            &*db.writer()?,
            &state,
            &autorisation,
            (confiance, session.as_deref()),
            DUREE,
        )?)
    })
    .await
    .map_err(|_| Issue::Indisponible)?;
    Ok((url, valeur))
}

async fn session_de_gestion(s: &Sessions, headers: &HeaderMap) -> Result<Vec<u8>, Issue> {
    let jeton = cookie_token(headers).ok_or(Issue::Refusee)?;
    database(&s.db, move |db| {
        Ok(super::comptes::proprietaire(&*db.reader()?, &jeton)?.map(|_| jeton.hash()))
    })
    .await
    .ok()
    .flatten()
    .map(|hache| hache.as_ref().to_vec())
    .ok_or(Issue::Refusee)
}

#[derive(Deserialize)]
struct Retour {
    code: Option<String>,
    state: Option<String>,
    error: Option<String>,
}

/// Ce qu’ouvre un retour vérifié.
enum Conclusion {
    Session { jeton: Token, confiance: bool },
    Attente(Token),
    Rattachee,
}

async fn retour(
    State(s): State<Arc<Sessions>>,
    headers: HeaderMap,
    Query(retour): Query<Retour>,
) -> Response {
    let effacer = cookie_nomme(TENTATIVE, "", Some(0), true);
    match conclure(&s, &headers, retour).await {
        Ok(Conclusion::Session { jeton, confiance }) => {
            let duree = confiance.then_some(s.config.duree(confiance));
            let session = super::cookie(&jeton.encode(), duree);
            rediriger("/", None, vec![effacer, session])
        }
        Ok(Conclusion::Attente(jeton)) => {
            let attente = cookie_nomme(ATTENTE, &jeton.encode(), Some(DUREE), false);
            rediriger("/", Some("a_rattacher"), vec![effacer, attente])
        }
        Ok(Conclusion::Rattachee) => rediriger("/reglages", Some("rattachee"), vec![effacer]),
        Err((issue, depuis_session)) => {
            rediriger(page(depuis_session), Some(issue.code()), vec![effacer])
        }
    }
}

/// Vérifie le retour du fournisseur. L’erreur dit aussi si la tentative venait d’une
/// session, pour renvoyer vers ses réglages.
async fn conclure(
    s: &Sessions,
    headers: &HeaderMap,
    retour: Retour,
) -> Result<Conclusion, (Issue, bool)> {
    let state = retour.state.ok_or((Issue::Refusee, false))?;
    let attendu = valeur_cookie(headers, TENTATIVE).ok_or((Issue::Refusee, false))?;
    if !bool::from(state.as_bytes().ct_eq(attendu.as_bytes())) {
        return Err((Issue::Refusee, false));
    }
    let hache = hacher(&state);
    let tentative = database(&s.db, move |db| {
        Ok(stockage::reprendre(&*db.writer()?, &hache)?)
    })
    .await
    .map_err(|_| (Issue::Indisponible, false))?
    .ok_or((Issue::Refusee, false))?;
    let depuis_session = tentative.session.is_some();
    let erreur = |issue| (issue, depuis_session);
    if retour.error.is_some() {
        return Err(erreur(Issue::Annulee));
    }
    let code = retour.code.ok_or(erreur(Issue::Refusee))?;
    let reglage = reglage(s).await.map_err(erreur)?;
    let metadonnees = s
        .federation
        .decouvrir(&reglage.emetteur)
        .await
        .map_err(|_| erreur(Issue::Indisponible))?;
    let identite = s
        .federation
        .identifier(
            metadonnees,
            &reglage,
            code,
            (tentative.verificateur, tentative.nonce),
        )
        .await
        .map_err(|echec| {
            erreur(match echec {
                Echec::Injoignable => Issue::Indisponible,
                Echec::Refus => Issue::Refusee,
            })
        })?;
    match tentative.session {
        Some(session) => lier(s, session, identite).await.map_err(erreur),
        None => ouvrir(s, identite, tentative.confiance, reglage.creation)
            .await
            .map_err(erreur),
    }
}

async fn lier(s: &Sessions, session: Vec<u8>, identite: Identite) -> Result<Conclusion, Issue> {
    let lien = database(&s.db, move |db| {
        Ok(stockage::lier(&mut *db.writer()?, &session, &identite)?)
    })
    .await
    .map_err(|_| Issue::Indisponible)?;
    match lien {
        Lien::Fait => Ok(Conclusion::Rattachee),
        Lien::AutreProfil => Err(Issue::DejaLiee),
        Lien::SessionPerdue => Err(Issue::Refusee),
    }
}

async fn ouvrir(
    s: &Sessions,
    identite: Identite,
    confiance: bool,
    creation: bool,
) -> Result<Conclusion, Issue> {
    let indisponible = |_| Issue::Indisponible;
    let jeton = Token::generate().map_err(indisponible)?;
    let hache = jeton.hash();
    let (profil, identite) = database(&s.db, move |db| {
        Ok((stockage::profil(&*db.reader()?, &identite)?, identite))
    })
    .await
    .map_err(|_| Issue::Indisponible)?;
    let Some(profil) = profil else {
        if !creation {
            return Err(Issue::Inconnue);
        }
        database(&s.db, move |db| {
            Ok(stockage::mettre_en_attente(
                &*db.writer()?,
                &hache,
                &identite,
                DUREE,
            )?)
        })
        .await
        .map_err(|_| Issue::Indisponible)?;
        return Ok(Conclusion::Attente(jeton));
    };
    // Chaque boîte reprend avec son propre secret ; un refus la marque à reconnecter.
    let verifications = profil
        .boites
        .iter()
        .map(|&boite| s.sync.verifier_secret(boite));
    let _ = tokio::time::timeout(VERIFICATION, futures_util::future::join_all(verifications)).await;
    let ttl = s.config.duree(confiance);
    let jeton = database(&s.db, move |db| {
        store::ouvrir(
            &mut *db.writer()?,
            profil.principale,
            profil.adresse,
            &jeton,
            None,
            ttl,
            confiance,
        )?;
        Ok(jeton)
    })
    .await
    .map_err(|_| Issue::Indisponible)?;
    Ok(Conclusion::Session { jeton, confiance })
}

/// Après la preuve d’une boîte, lie l’identité qui attendait. Rend le cookie qui l’efface,
/// ou le refus si la boîte n’est pas la principale de son profil.
pub(super) async fn rattacher_attente(
    s: &Sessions,
    headers: &HeaderMap,
    compte: i64,
) -> Result<Option<String>, ApiError> {
    let Some(jeton) = attente(headers) else {
        return Ok(None);
    };
    let hache = jeton.hash();
    let issue = database(&s.db, move |db| {
        Ok(stockage::rattacher_attente(
            &mut *db.writer()?,
            &hache,
            compte,
        )?)
    })
    .await?;
    if issue == Rattachement::NonPrincipale {
        return Err(api_error(
            StatusCode::FORBIDDEN,
            "rattachement_principal",
            "Rattachez votre identité avec l’adresse principale de votre profil.",
        ));
    }
    Ok(Some(cookie_nomme(ATTENTE, "", Some(0), false)))
}

async fn abandonner(
    State(s): State<Arc<Sessions>>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    if let Some(jeton) = attente(&headers) {
        let hache = jeton.hash();
        database(&s.db, move |db| {
            Ok(stockage::abandonner(&*db.writer()?, &hache)?)
        })
        .await?;
    }
    Ok((
        StatusCode::NO_CONTENT,
        [(SET_COOKIE, cookie_nomme(ATTENTE, "", Some(0), false))],
    )
        .into_response())
}

async fn detacher(
    State(s): State<Arc<Sessions>>,
    headers: HeaderMap,
) -> Result<StatusCode, ApiError> {
    let jeton = cookie_token(&headers).ok_or_else(super::expired)?;
    let hache = jeton.hash();
    database(&s.db, move |db| {
        Ok(stockage::detacher(&*db.writer()?, &hache)?)
    })
    .await?
    .map(|_| StatusCode::NO_CONTENT)
    .ok_or_else(super::interdit)
}
