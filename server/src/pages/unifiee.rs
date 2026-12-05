//! Lecture des index de Réception autorisés par le cookie, dans un même instantané SQLite.
use super::*;
use crate::session::etiquettes::Etiquette;
use axum::{
    extract::{FromRequestParts, Request},
    response::{IntoResponse, Response},
};
use rusqlite::{Connection, params};
use std::cmp::Reverse;

#[derive(Serialize)]
struct Boite {
    id: i64,
    adresse: String,
    etiquette: Etiquette,
    revision: i64,
    total: i64,
    en_attente: i64,
}

#[derive(Serialize)]
struct Ligne {
    compte: i64,
    #[serde(flatten)]
    fil: Thread,
}

#[derive(Serialize, Deserialize)]
struct Suite {
    boites: Vec<i64>,
    date: i64,
    compte: i64,
    fil: String,
}

#[derive(Serialize)]
struct Reception {
    boites: Vec<Boite>,
    nouveaux: Vec<Ligne>,
    deja_vus: Vec<Ligne>,
    total: i64,
    curseur_suivant: Option<String>,
}

pub(super) async fn reception(
    State(db): State<Arc<Database>>,
    Extension(config): Extension<PageConfig>,
    parameters: Result<Query<Parameters>, QueryRejection>,
    request: Request,
) -> Result<Response, ApiError> {
    let (mut parts, _) = request.into_parts();
    let Query(p) = parameters.map_err(|_| invalid())?;
    match p.unifiee {
        None | Some(0) => {
            let compte = CompteAuthentifie::from_request_parts(&mut parts, &db).await?;
            page(
                db,
                compte.account_id,
                Scope::View("reception".into()),
                config,
                Ok(Query(p)),
            )
            .await
            .map(IntoResponse::into_response)
        }
        Some(1) => {
            let (jeton, cible) = crate::session::acces_reception(&parts)?;
            let taille = p.taille.unwrap_or(config.size);
            if !SIZES.contains(&taille) {
                return Err(invalid());
            }
            tokio::task::spawn_blocking(move || {
                let mut lecteur = db.reader().map_err(unavailable)?;
                let tx = lecteur.transaction().map_err(unavailable)?;
                let boites = boites(&tx, jeton.as_ref()).map_err(unavailable)?;
                if boites.is_empty() {
                    return Err(crate::session::expired());
                }
                if cible.is_some_and(|id| !boites.iter().any(|b| b.id == id)) {
                    return Err(crate::session::interdit());
                }
                fusionner(&tx, boites, taille, p.curseur)
            })
            .await
            .map_err(unavailable)?
            .map(|p| Json(p).into_response())
        }
        _ => Err(invalid()),
    }
}

fn boites(db: &Connection, jeton: &[u8]) -> rusqlite::Result<Vec<Boite>> {
    db.prepare_cached(
        "SELECT s.id,s.address,r.revision,coalesce(c.total,0),coalesce((SELECT total FROM list_counts t WHERE t.account_id=s.id AND t.scope='tri'),0),
         coalesce(e.name,substr(s.address,1,min(instr(s.address,'@')-1,32))),
         coalesce(e.color,(s.id-1)%6) FROM session_mailboxes s
         LEFT JOIN mailbox_labels e ON e.account_id=s.id
         JOIN account_revisions r ON r.account_id=s.id
         LEFT JOIN list_counts c ON c.account_id=s.id AND c.scope='reception'
         WHERE s.token_hash=?1 ORDER BY s.id",
    )?
    .query_map([jeton], |r| {
        Ok(Boite {
            id: r.get(0)?,
            adresse: r.get(1)?,
            revision: r.get(2)?,
            total: r.get(3)?,
            en_attente: r.get(4)?,
            etiquette: Etiquette { nom: r.get(5)?, couleur: r.get(6)? },
        })
    })?
    .collect()
}

fn tranche(
    db: &Connection,
    compte: i64,
    limite: usize,
    suite: Option<&Suite>,
) -> rusqlite::Result<Vec<Ligne>> {
    // Chaque boîte bénéficie de son index (compte, vue, date, fil), même en fin de liste.
    let limite = limite as i64;
    let borne = if suite.is_some() {
        " AND p.received_at<=?4 AND (p.received_at,p.account_id,p.item)<(?4,?5,?6)"
    } else {
        ""
    };
    let sql = format!(
        "{}{borne} ORDER BY p.received_at DESC,p.item DESC LIMIT ?3",
        storage::SELECT_PAGE
    );
    let mut stmt = db.prepare_cached(&sql)?;
    let lignes = match suite {
        Some(s) => stmt.query(params![
            compte,
            "reception",
            limite,
            s.date,
            s.compte,
            s.fil
        ])?,
        None => stmt.query(params![compte, "reception", limite])?,
    };
    lignes
        .mapped(|r| {
            Ok(Ligne {
                compte,
                fil: storage::thread(r)?,
            })
        })
        .collect()
}

fn fusionner(
    db: &Connection,
    boites: Vec<Boite>,
    taille: usize,
    curseur: Option<String>,
) -> Result<Reception, ApiError> {
    let ids: Vec<_> = boites.iter().map(|b| b.id).collect();
    let suite = curseur
        .map(|c| {
            let s: Suite = serde_json::from_slice(&hex::decode(c).map_err(|_| invalid())?)
                .map_err(|_| invalid())?;
            if s.boites != ids || !ids.contains(&s.compte) {
                return Err(invalid());
            }
            Ok(s)
        })
        .transpose()?;
    let mut lignes = Vec::new();
    for b in &boites {
        lignes.extend(tranche(db, b.id, taille + 1, suite.as_ref()).map_err(unavailable)?);
    }
    lignes.sort_unstable_by(|a, b| {
        let ordre = |l: &Ligne| Reverse((l.fil.date, l.compte));
        ordre(a)
            .cmp(&ordre(b))
            .then_with(|| b.fil.id.cmp(&a.fil.id))
    });
    let reste = lignes.len() > taille;
    lignes.truncate(taille);
    let curseur_suivant = reste.then(|| {
        let l = lignes.last().expect("la taille de page est positive");
        let s = Suite {
            boites: ids,
            date: l.fil.date,
            compte: l.compte,
            fil: l.fil.id.clone(),
        };
        hex::encode(serde_json::to_vec(&s).expect("curseur de champs JSON scalaires"))
    });
    let total = boites.iter().map(|b| b.total).sum();
    let (nouveaux, deja_vus) = lignes.into_iter().partition(|l| l.fil.non_lu);
    Ok(Reception {
        boites,
        nouveaux,
        deja_vus,
        total,
        curseur_suivant,
    })
}
