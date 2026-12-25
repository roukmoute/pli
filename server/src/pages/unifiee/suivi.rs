//! Rattrapage du préfixe déjà affiché, puis lecture facultative de sa suite dans le même instantané.
use super::*;
use axum::http::request::Parts;
use rusqlite::params;
use std::collections::BTreeMap;

#[derive(Deserialize)]
pub(in crate::pages) struct Demande {
    revisions: BTreeMap<i64, i64>,
    borne: Option<Cle>,
    capacite: usize,
    ajout: usize,
}

#[derive(Default, Serialize)]
pub(in crate::pages) struct Lot {
    boites: Vec<Boite>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reponses: Option<Apercu>,
    remplaces: Vec<i64>,
    modifies: Vec<Ligne>,
    retires: BTreeMap<i64, Vec<String>>,
    suivants: Vec<Ligne>,
}

fn journal(
    db: &Connection,
    portee: &str,
    compte: i64,
    depuis: i64,
    borne: &Cle,
    visibles: &mut Vec<Cle>,
    lot: &mut Lot,
) -> rusqlite::Result<()> {
    let mut stmt = db.prepare_cached(
        "SELECT c.item,p.ordered_at FROM
        (SELECT DISTINCT item FROM change_items WHERE account_id=?1 AND revision>?2 AND scope=?3) c
        LEFT JOIN list_threads p ON p.account_id=?1 AND p.scope=?3 AND p.item=c.item",
    )?;
    let mut lignes = stmt.query(params![compte, depuis, portee])?;
    while let Some(r) = lignes.next()? {
        let fil: String = r.get(0)?;
        if let Some(ouverture) = r.get::<_, Option<i64>>(1)? {
            let cle = Cle {
                rang: Rang { ouverture },
                compte,
                fil,
            };
            if &cle >= borne {
                visibles.push(cle);
                continue;
            }
            lot.retires.entry(compte).or_default().push(cle.fil);
        } else {
            lot.retires.entry(compte).or_default().push(fil);
        }
    }
    Ok(())
}

fn rattraper(
    db: &Connection,
    portee: &str,
    b: &Boite,
    d: &Demande,
    borne: &Cle,
    visibles: &mut Vec<Cle>,
    lot: &mut Lot,
) -> rusqlite::Result<()> {
    let depuis = d.revisions.get(&b.id).copied();
    if depuis == Some(b.revision) {
        return Ok(());
    }
    let minimum: i64 = db
        .prepare_cached(
            "SELECT coalesce(min(revision)-1,?2) FROM change_revisions WHERE account_id=?1",
        )?
        .query_row(params![b.id, b.revision], |r| r.get(0))?;
    if let Some(debut) = depuis.filter(|n| (minimum..=b.revision).contains(n)) {
        return journal(db, portee, b.id, debut, borne, visibles, lot);
    }
    // Nouvelle boîte ou historique expiré : seule la portion visible de cette boîte est remplacée.
    lot.remplaces.push(b.id);
    visibles.extend(
        index::tranche(db, portee, &[b.id], d.capacite, None)?
            .into_iter()
            .take_while(|c| c >= borne),
    );
    Ok(())
}

fn lire_lot(
    db: &Connection,
    portee: &str,
    boites: Vec<Boite>,
    demande: Demande,
) -> rusqlite::Result<Lot> {
    let mut lot = Lot::default();
    if let Some(borne) = &demande.borne {
        let mut visibles = Vec::new();
        for b in &boites {
            rattraper(db, portee, b, &demande, borne, &mut visibles, &mut lot)?;
        }
        // Une rafale d’arrivées ne doit pas envoyer plus de résumés que de places à l’écran.
        visibles.sort_unstable_by(|a, b| b.cmp(a));
        if visibles.len() > demande.capacite {
            for c in visibles.drain(demande.capacite..) {
                lot.retires.entry(c.compte).or_default().push(c.fil);
            }
        }
        lot.modifies = index::resumes(db, portee, &visibles)?;
    }
    if demande.ajout > 0 {
        let ids: Vec<_> = boites.iter().map(|b| b.id).collect();
        let suite = index::tranche(db, portee, &ids, demande.ajout, demande.borne.as_ref())?;
        lot.suivants = index::resumes(db, portee, &suite)?;
    }
    lot.reponses = pile(db, &boites)?;
    lot.boites = boites;
    Ok(lot)
}

pub(in crate::pages) async fn changements(
    State(db): State<Arc<Database>>,
    Path(nom): Path<String>,
    parts: Parts,
    Json(d): Json<Demande>,
) -> Result<Json<Lot>, ApiError> {
    let portee = portee(&nom)?;
    let (jeton, cible) = crate::session::acces_reception(&parts)?;
    if d.ajout > 100 || d.capacite == 0 || d.capacite > i64::MAX as usize {
        return Err(invalid());
    }
    tokio::task::spawn_blocking(move || {
        let mut reader = db.reader().map_err(unavailable)?;
        let tx = reader.transaction().map_err(unavailable)?;
        let boites = autorisees(&tx, jeton.as_ref(), cible, portee)?;
        lire_lot(&tx, portee, boites, d)
            .map(Json)
            .map_err(unavailable)
    })
    .await
    .map_err(unavailable)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn une_revision_inchangee_ne_relit_aucun_index_de_fils() -> rusqlite::Result<()> {
        let db = Connection::open_in_memory()?;
        // Toute lecture du journal ou des fils échouerait dans cette connexion sans tables.
        let boites = vec![Boite {
            id: 1,
            adresse: "alice@recette.test".into(),
            etiquette: crate::session::etiquettes::Etiquette {
                nom: "Alice".into(),
                couleur: 0,
            },
            revision: 4,
            total: 12,
            en_attente: 1,
            plus_tard: 0,
        }];
        let demande = Demande {
            revisions: BTreeMap::from([(1, 4)]),
            borne: Some(Cle {
                compte: 1,
                rang: Rang { ouverture: 12 },
                fil: "dernier".into(),
            }),
            capacite: 30,
            ajout: 0,
        };
        let lot = lire_lot(&db, "reception", boites, demande)?;
        assert!(lot.suivants.is_empty());
        assert!(lot.modifies.is_empty());
        assert_eq!(lot.boites[0].en_attente, 1);
        Ok(())
    }
}
