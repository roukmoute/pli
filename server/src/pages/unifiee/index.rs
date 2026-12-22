//! Fusion des index couvrants. SQLite ne lit les messages qu’après la limite globale.
use super::{Cle, Ligne, storage};
use rusqlite::{Connection, params, params_from_iter, types::Value};

fn requete(comptes: &[i64], apres: Option<&Cle>) -> String {
    let sources = comptes.iter().enumerate().map(|(i, compte)| {
        let borne = match apres {
            Some(c) if *compte == c.compte => " AND (ordered_at,item)<(?2,?3)",
            Some(c) if *compte > c.compte => " AND ordered_at<?2",
            Some(_) => " AND ordered_at<=?2",
            None => "",
        };
        format!("SELECT ordered_at,account_id,item FROM list_threads WHERE scope=?4 AND account_id=?{}{borne}", i + 5)
    }).collect::<Vec<_>>().join(" UNION ALL ");
    format!("{sources} ORDER BY ordered_at DESC,account_id DESC,item DESC LIMIT ?1")
}

pub(super) fn tranche(
    db: &Connection,
    portee: &str,
    comptes: &[i64],
    taille: usize,
    apres: Option<&Cle>,
) -> rusqlite::Result<Vec<Cle>> {
    let mut cles = Vec::new();
    // Le nombre de termes d’un SELECT composé est limité par SQLite.
    for groupe in comptes.chunks(64) {
        let mut valeurs = vec![
            Value::Integer(taille as i64),
            Value::Null,
            Value::Null,
            portee.to_owned().into(),
        ];
        if let Some(c) = apres {
            valeurs[1] = c.rang.ouverture.into();
            valeurs[2] = c.fil.clone().into();
        }
        valeurs.extend(groupe.iter().copied().map(Value::Integer));
        let mut stmt = db.prepare_cached(&requete(groupe, apres))?;
        let lignes = stmt.query_map(params_from_iter(valeurs), |r| {
            Ok(Cle {
                rang: super::Rang {
                    ouverture: r.get(0)?,
                },
                compte: r.get(1)?,
                fil: r.get(2)?,
            })
        })?;
        for ligne in lignes {
            cles.push(ligne?);
        }
    }
    if comptes.len() > 64 {
        cles.sort_unstable_by(|a, b| b.cmp(a));
        cles.truncate(taille);
    }
    Ok(cles)
}

pub(super) fn resumes(db: &Connection, portee: &str, cles: &[Cle]) -> rusqlite::Result<Vec<Ligne>> {
    if cles.is_empty() {
        return Ok(Vec::new());
    }
    let mut stmt = db.prepare_cached(&format!("{} AND p.item=?3", storage::SELECT_PAGE))?;
    cles.iter()
        .map(|c| {
            Ok(Ligne {
                compte: c.compte,
                fil: stmt.query_row(params![c.compte, portee, c.fil], storage::thread)?,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fusionne_aussi_au_dela_d_un_groupe_et_cherche_la_suite_dans_l_index() -> rusqlite::Result<()>
    {
        let db = Connection::open_in_memory()?;
        db.execute_batch(
            "CREATE TABLE list_threads(account_id INTEGER,scope TEXT,ordered_at INTEGER,item TEXT);
            CREATE INDEX list_page ON list_threads(account_id,scope,ordered_at DESC,item DESC);",
        )?;
        let ids: Vec<i64> = (1..=65).collect();
        for id in &ids {
            db.execute(
                "INSERT INTO list_threads VALUES(?1,'reception',100,'z'),(?1,'reception',100,'a')",
                [id],
            )?;
        }
        let debut = tranche(&db, "reception", &ids, 3, None)?;
        assert_eq!(
            debut
                .iter()
                .map(|c| (c.compte, c.fil.as_str()))
                .collect::<Vec<_>>(),
            [(65, "z"), (65, "a"), (64, "z")]
        );
        let suite = tranche(&db, "reception", &ids, 3, debut.last())?;
        assert_eq!(
            suite
                .iter()
                .map(|c| (c.compte, c.fil.as_str()))
                .collect::<Vec<_>>(),
            [(64, "a"), (63, "z"), (63, "a")]
        );
        let sql = format!(
            "EXPLAIN QUERY PLAN {}",
            requete(&[63, 64, 65], debut.last())
        );
        let mut plan = db.prepare(&sql)?;
        let lignes = plan
            .query_map(params![3, 100, "z", "reception", 63, 64, 65], |r| {
                r.get::<_, String>(3)
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        assert_eq!(
            lignes
                .iter()
                .filter(|s| s.contains("USING COVERING INDEX list_page"))
                .count(),
            3
        );
        assert!(lignes.iter().all(|s| !s.contains("TEMP B-TREE")));
        Ok(())
    }
}
