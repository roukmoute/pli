//! Réponse automatique, signatures et redirection de la fausse API. Chaque boîte garde ses
//! modèles de réponse, dont un seul est actif à la fois, et sa redirection. Ses adresses
//! validées sont celle de la boîte, sous le domaine du banc, et un alias.
use axum::{
    body::Bytes,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::{Map, Value, json};

use super::{Boite, Droit, FausseApi, INTROUVABLE, INVALIDE, Rejet, fait, lire, succes};

/// Longueur maximale du texte d’une réponse, en caractères.
const MESSAGE_MAX: usize = 65_536;
/// Nombre maximal d’adresses d’une redirection.
const DESTINATIONS_MAX: usize = 100;
/// Domaine des boîtes du banc.
const DOMAINE: &str = "recette.test";
/// Identifiants des adresses validées : la boîte, puis son alias.
const COMPTE: i64 = 7001;
const ALIAS: i64 = 7002;

/// Un modèle de réponse automatique.
#[derive(Clone, Debug)]
pub(crate) struct Modele {
    pub(crate) id: i64,
    pub(crate) name: String,
    pub(crate) message: String,
    pub(crate) is_active: bool,
    pub(crate) is_recurrent: bool,
    pub(crate) reply_from_id: i64,
    pub(crate) started_at: Option<i64>,
    pub(crate) ended_at: Option<i64>,
}

/// La redirection d’une boîte : désactivée, elle n’a aucune adresse.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct Transfert {
    pub(crate) actif: bool,
    pub(crate) adresses: Vec<String>,
    /// La boîte efface le courrier qu’elle transfère.
    pub(crate) sans_copie: bool,
    /// Le courrier indésirable part aussi.
    pub(crate) indesirables: bool,
}

/// Les adresses d’où une réponse de la boîte peut partir.
fn validees(boite: &str) -> Value {
    let adresse = |id: i64, email: String, compte: bool| {
        json!({
            "id": id,
            "email": email,
            "email_idn": email,
            "is_account": compte,
            "is_verified": true,
            "is_removable": !compte,
        })
    };
    json!([
        adresse(ALIAS, format!("alias.{boite}@{DOMAINE}"), false),
        adresse(COMPTE, format!("{boite}@{DOMAINE}"), true),
    ])
}

impl Modele {
    fn json(&self, boite: &str) -> Value {
        json!({
            "id": self.id,
            "name": self.name,
            "message": self.message,
            "is_active": self.is_active,
            "started_at": self.started_at,
            "ended_at": self.ended_at,
            "is_recurrent": self.is_recurrent,
            "valid_emails": validees(boite),
        })
    }
}

fn message_valable(message: &str) -> bool {
    !message.trim().is_empty() && message.chars().count() <= MESSAGE_MAX
}

/// Une période dont le début précède la fin, quand les deux sont connus.
fn periode_valable(debut: Option<i64>, fin: Option<i64>) -> bool {
    debut.zip(fin).is_none_or(|(debut, fin)| debut < fin)
}

pub(crate) async fn modeles(
    State(api): State<FausseApi>,
    Path((hebergement, boite)): Boite,
    entetes: HeaderMap,
) -> Response {
    let nom = boite.clone();
    let mut etat = api.etat();
    match etat.autoriser(&entetes, hebergement, boite, None) {
        Ok(fausse) => succes(
            StatusCode::OK,
            Value::Array(fausse.repondeurs.iter().map(|m| m.json(&nom)).collect()),
        ),
        Err(refus) => refus.into_response(),
    }
}

#[derive(Deserialize)]
struct Nouveau {
    name: String,
    message: String,
    is_recurrent: bool,
    reply_from_id: i64,
    #[serde(default)]
    started_at: Option<i64>,
    #[serde(default)]
    ended_at: Option<i64>,
}

/// Ajoute un modèle inactif et rend son identifiant.
pub(crate) async fn ajouter_modele(
    State(api): State<FausseApi>,
    Path((hebergement, boite)): Boite,
    entetes: HeaderMap,
    corps: Bytes,
) -> Response {
    let mut etat = api.etat();
    let id = etat.suivant;
    let ajout = || -> Result<Response, Rejet> {
        let fausse = etat.autoriser(&entetes, hebergement, boite, Some(Droit::Repondeurs))?;
        let nouveau: Nouveau = lire(&corps)?;
        if nouveau.name.trim().is_empty()
            || !message_valable(&nouveau.message)
            || !periode_valable(nouveau.started_at, nouveau.ended_at)
            || ![COMPTE, ALIAS].contains(&nouveau.reply_from_id)
        {
            return Err(INVALIDE);
        }
        fausse.repondeurs.push(Modele {
            id,
            name: nouveau.name,
            message: nouveau.message,
            is_active: false,
            is_recurrent: nouveau.is_recurrent,
            reply_from_id: nouveau.reply_from_id,
            started_at: nouveau.started_at,
            ended_at: nouveau.ended_at,
        });
        Ok(succes(StatusCode::CREATED, json!(id)))
    };
    let reponse = ajout();
    if reponse.is_ok() {
        etat.suivant += 1;
    }
    reponse.unwrap_or_else(IntoResponse::into_response)
}

/// Une borne de période : absente, elle reste ; nulle, elle s’efface.
fn borne(
    demande: &Map<String, Value>,
    cle: &str,
    actuelle: Option<i64>,
) -> Result<Option<i64>, Rejet> {
    match demande.get(cle) {
        None => Ok(actuelle),
        Some(Value::Null) => Ok(None),
        Some(valeur) => valeur.as_i64().map(Some).ok_or(INVALIDE),
    }
}

/// Un texte de la demande, s’il y figure.
fn texte(demande: &Map<String, Value>, cle: &str, actuel: &str) -> Result<String, Rejet> {
    demande.get(cle).map_or(Ok(actuel.to_owned()), |valeur| {
        valeur.as_str().map(str::to_owned).ok_or(INVALIDE)
    })
}

/// Un drapeau de la demande, s’il y figure.
fn drapeau(demande: &Map<String, Value>, cle: &str, actuel: bool) -> Result<bool, Rejet> {
    demande
        .get(cle)
        .map_or(Ok(actuel), |valeur| valeur.as_bool().ok_or(INVALIDE))
}

/// Modifie un modèle ; l’activer désactive les autres.
pub(crate) async fn modifier_modele(
    State(api): State<FausseApi>,
    Path((hebergement, boite, id)): Path<(i64, String, i64)>,
    entetes: HeaderMap,
    corps: Bytes,
) -> Response {
    let mut etat = api.etat();
    let modification = || -> Result<Response, Rejet> {
        let fausse = etat.autoriser(&entetes, hebergement, boite, Some(Droit::Repondeurs))?;
        let demande: Map<String, Value> = lire(&corps)?;
        let actif = demande
            .get("is_active")
            .and_then(Value::as_bool)
            .ok_or(INVALIDE)?;
        let rang = fausse
            .repondeurs
            .iter()
            .position(|m| m.id == id)
            .ok_or(INTROUVABLE)?;
        let ancien = &fausse.repondeurs[rang];
        let modele = Modele {
            id,
            name: texte(&demande, "name", &ancien.name)?,
            message: texte(&demande, "message", &ancien.message)?,
            is_active: actif,
            is_recurrent: drapeau(&demande, "is_recurrent", ancien.is_recurrent)?,
            reply_from_id: ancien.reply_from_id,
            started_at: borne(&demande, "started_at", ancien.started_at)?,
            ended_at: borne(&demande, "ended_at", ancien.ended_at)?,
        };
        if modele.name.trim().is_empty()
            || !message_valable(&modele.message)
            || !periode_valable(modele.started_at, modele.ended_at)
        {
            return Err(INVALIDE);
        }
        if actif {
            for autre in &mut fausse.repondeurs {
                autre.is_active = false;
            }
        }
        fausse.repondeurs[rang] = modele;
        Ok(fait(StatusCode::OK))
    };
    modification().unwrap_or_else(IntoResponse::into_response)
}

/// La liste des signatures, dont Pli ne lit que les adresses validées.
pub(crate) async fn signatures(
    State(api): State<FausseApi>,
    Path((hebergement, boite)): Boite,
    entetes: HeaderMap,
) -> Response {
    let nom = boite.clone();
    let mut etat = api.etat();
    etat.lectures_signatures += 1;
    match etat.autoriser(&entetes, hebergement, boite, None) {
        Ok(_) => succes(
            StatusCode::OK,
            json!({ "signatures": [], "valid_emails": validees(&nom) }),
        ),
        Err(refus) => refus.into_response(),
    }
}

pub(crate) async fn transfert(
    State(api): State<FausseApi>,
    Path((hebergement, boite)): Boite,
    entetes: HeaderMap,
) -> Response {
    let mut etat = api.etat();
    match etat.autoriser(&entetes, hebergement, boite, None) {
        Ok(fausse) => {
            let transfert = &fausse.redirection;
            let adresses: Vec<Value> = transfert
                .adresses
                .iter()
                .map(|a| json!({ "email": a, "email_idn": a }))
                .collect();
            succes(
                StatusCode::OK,
                json!({
                    "is_enabled": transfert.actif,
                    "redirect_adresses": adresses,
                    "has_dont_deliver": transfert.sans_copie,
                    "has_forward_spam": transfert.indesirables,
                }),
            )
        }
        Err(refus) => refus.into_response(),
    }
}

/// Une adresse plausible : une partie locale, un domaine, aucun blanc.
fn adresse_valable(adresse: &str) -> bool {
    adresse
        .split_once('@')
        .is_some_and(|(local, domaine)| !local.is_empty() && !domaine.is_empty())
        && !adresse.chars().any(|c| c.is_whitespace() || c.is_control())
}

/// Les adresses de destination demandées : de une à cent adresses plausibles.
fn destinations(valeur: &Value) -> Result<Vec<String>, Rejet> {
    let adresses = valeur
        .as_array()
        .ok_or(INVALIDE)?
        .iter()
        .map(|a| {
            a.as_str()
                .filter(|a| adresse_valable(a))
                .map(str::to_owned)
                .ok_or(INVALIDE)
        })
        .collect::<Result<Vec<_>, _>>()?;
    if adresses.is_empty() || adresses.len() > DESTINATIONS_MAX {
        return Err(INVALIDE);
    }
    Ok(adresses)
}

/// Règle la redirection ; la désactiver retire toutes ses adresses.
pub(crate) async fn regler_transfert(
    State(api): State<FausseApi>,
    Path((hebergement, boite)): Boite,
    entetes: HeaderMap,
    corps: Bytes,
) -> Response {
    let mut etat = api.etat();
    let reglage = || -> Result<Response, Rejet> {
        let fausse = etat.autoriser(&entetes, hebergement, boite, Some(Droit::Redirections))?;
        let demande: Map<String, Value> = lire(&corps)?;
        let ancien = &fausse.redirection;
        let mut transfert = Transfert {
            actif: drapeau(&demande, "is_enabled", ancien.actif)?,
            adresses: demande
                .get("redirect_addresses")
                .map_or(Ok(ancien.adresses.clone()), destinations)?,
            sans_copie: drapeau(&demande, "has_dont_deliver", ancien.sans_copie)?,
            indesirables: drapeau(&demande, "has_forward_spam", ancien.indesirables)?,
        };
        if !transfert.actif {
            transfert.adresses.clear();
        } else if transfert.adresses.is_empty() {
            return Err(INVALIDE);
        }
        fausse.redirection = transfert;
        Ok(fait(StatusCode::OK))
    };
    reglage().unwrap_or_else(IntoResponse::into_response)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::{DESTINATIONS_MAX, adresse_valable, destinations, periode_valable};

    #[test]
    fn une_periode_va_d_un_debut_a_une_fin_plus_tardive() {
        assert!(periode_valable(Some(10), Some(20)));
        assert!(!periode_valable(Some(20), Some(20)));
        assert!(!periode_valable(Some(30), Some(20)));
        assert!(periode_valable(None, Some(20)) && periode_valable(Some(20), None));
    }

    #[test]
    fn une_adresse_plausible_a_une_partie_locale_un_domaine_et_aucun_blanc() {
        assert!(adresse_valable("bob@exemple.test"));
        for invalide in [
            "bob.exemple.test",
            "@exemple.test",
            "bob@",
            "bob @exemple.test",
            "bob@exemple.test\u{7}",
        ] {
            assert!(!adresse_valable(invalide), "{invalide:?}");
        }
    }

    #[test]
    fn une_redirection_va_d_une_a_cent_adresses() {
        assert!(destinations(&json!([])).is_err());
        let cent = vec!["bob@exemple.test"; DESTINATIONS_MAX];
        assert_eq!(
            destinations(&json!(cent)).ok().map(|a| a.len()),
            Some(DESTINATIONS_MAX)
        );
        let cent_une = vec!["bob@exemple.test"; DESTINATIONS_MAX + 1];
        assert!(destinations(&json!(cent_une)).is_err());
    }
}
