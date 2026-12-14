//! Préférences du compte actif, et réglages de l’instance qui les encadrent. Chaque
//! réglage de l’instance dit si le compte peut le surcharger ; verrouillé, il s’impose.
//! Le thème, la largeur de lecture et la densité se règlent ensuite par appareil.
pub(crate) mod stockage;
#[cfg(test)]
mod tests;

use std::sync::Arc;

use axum::{
    Extension, Json, Router, extract::State, extract::rejection::JsonRejection, http::StatusCode,
    routing::get,
};
use serde::Serialize;

use crate::{
    db::Database,
    http::{ApiError, api_error},
    lecture::sqlite,
    pages::PageConfig,
    session::CompteAuthentifie,
};
pub(crate) use stockage::{
    Densite, DuCompte, FormatHoraire, Globaux, LIGNES, Langue, Largeur, Reglage, Theme,
};

pub(crate) fn router(config: PageConfig) -> Router<Arc<Database>> {
    Router::new()
        .route("/v1/preferences", get(lire).put(regler))
        .layer(Extension(config))
}

/// Une préférence telle que le compte la voit : sa valeur, si elle vient de l’instance ou
/// du défaut plutôt que du compte, et s’il peut la changer.
#[derive(Debug, PartialEq, Serialize)]
pub(crate) struct Etat<T> {
    valeur: T,
    herite: bool,
    modifiable: bool,
}

#[derive(Debug, PartialEq, Serialize)]
pub(crate) struct Vue {
    langue: Etat<Langue>,
    fuseau: Etat<Option<String>>,
    format_horaire: Etat<FormatHoraire>,
    lignes_par_page: Etat<u8>,
    lu_a_l_ouverture: Etat<bool>,
    lecture_en_serie: Etat<bool>,
    // Réglages de l’appareil : l’instance donne leur valeur et dit s’ils sont libres.
    theme: Etat<Theme>,
    largeur_lecture: Etat<Largeur>,
    densite: Etat<Densite>,
}

/// Valeur que l’instance encadre : celle du compte s’il peut la choisir, sinon la sienne.
fn encadree<T>(instance: Reglage<T>, propre: Option<T>) -> Etat<T> {
    match propre.filter(|_| instance.modifiable) {
        Some(valeur) => Etat {
            valeur,
            herite: false,
            modifiable: true,
        },
        None => Etat {
            valeur: instance.valeur,
            herite: true,
            modifiable: instance.modifiable,
        },
    }
}

/// Valeur propre au compte, ou le comportement par défaut.
fn libre<T>(propre: Option<T>, defaut: T) -> Etat<T> {
    Etat {
        herite: propre.is_none(),
        valeur: propre.unwrap_or(defaut),
        modifiable: true,
    }
}

/// Réglage de l’instance que chaque appareil peut ensuite changer, s’il est libre.
fn de_l_instance<T>(instance: Reglage<T>) -> Etat<T> {
    Etat {
        valeur: instance.valeur,
        herite: true,
        modifiable: instance.modifiable,
    }
}

pub(crate) fn vue(g: Globaux, c: DuCompte, taille_serveur: usize) -> Vue {
    let taille = g
        .lignes_par_page
        .valeur
        .unwrap_or(u8::try_from(taille_serveur).unwrap_or(*LIGNES.end()));
    Vue {
        langue: encadree(g.langue, c.langue),
        fuseau: Etat {
            herite: c.fuseau.is_none(),
            valeur: c.fuseau,
            modifiable: true,
        },
        format_horaire: encadree(g.format_horaire, c.format_horaire),
        lignes_par_page: encadree(
            Reglage {
                valeur: taille,
                modifiable: g.lignes_par_page.modifiable,
            },
            c.lignes_par_page,
        ),
        lu_a_l_ouverture: libre(c.lu_a_l_ouverture, true),
        lecture_en_serie: libre(c.lecture_en_serie, false),
        theme: de_l_instance(g.theme),
        largeur_lecture: de_l_instance(g.largeur_lecture),
        densite: de_l_instance(g.densite),
    }
}

fn invalide() -> ApiError {
    api_error(
        StatusCode::UNPROCESSABLE_ENTITY,
        "reglage_invalide",
        "Préférence invalide.",
    )
}

fn verrouille() -> ApiError {
    api_error(
        StatusCode::UNPROCESSABLE_ENTITY,
        "reglage_verrouille",
        "L’administration a fixé ce réglage pour toute l’instance.",
    )
}

/// Vrai pour des préférences que la base peut garder : fuseau IANA, page de 1 à 100 lignes.
pub(crate) fn lisibles(p: &DuCompte) -> bool {
    p.fuseau
        .as_deref()
        .is_none_or(crate::horloge::fuseau_lisible)
        && p.lignes_par_page.is_none_or(|n| LIGNES.contains(&n))
}

/// Vrai quand le compte ne touche à aucun réglage que l’instance a verrouillé.
pub(crate) fn permises(g: &Globaux, p: &DuCompte) -> bool {
    (p.langue.is_none() || g.langue.modifiable)
        && (p.format_horaire.is_none() || g.format_horaire.modifiable)
        && (p.lignes_par_page.is_none() || g.lignes_par_page.modifiable)
}

async fn lire(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Extension(config): Extension<PageConfig>,
) -> Result<Json<Vue>, ApiError> {
    let compte = compte.account_id;
    sqlite(db, move |db| {
        let lecture = db.reader()?;
        Ok(vue(
            stockage::globaux(&lecture)?,
            stockage::du_compte(&lecture, compte)?,
            config.taille(),
        ))
    })
    .await
    .map(Json)
}

async fn regler(
    compte: CompteAuthentifie,
    State(db): State<Arc<Database>>,
    Extension(config): Extension<PageConfig>,
    entree: Result<Json<DuCompte>, JsonRejection>,
) -> Result<Json<Vue>, ApiError> {
    let Json(preferences) = entree
        .ok()
        .filter(|Json(p)| lisibles(p))
        .ok_or_else(invalide)?;
    let compte = compte.account_id;
    let globaux = sqlite(db.clone(), |db| stockage::globaux(&*db.reader()?)).await?;
    if !permises(&globaux, &preferences) {
        return Err(verrouille());
    }
    sqlite(db, move |db| {
        stockage::regler_compte(db, compte, &preferences)?;
        let lecture = db.reader()?;
        Ok(vue(
            stockage::globaux(&lecture)?,
            stockage::du_compte(&lecture, compte)?,
            config.taille(),
        ))
    })
    .await
    .map(Json)
}
