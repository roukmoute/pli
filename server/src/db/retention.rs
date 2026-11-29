use crate::Error;
use rusqlite::Connection;

pub(super) fn config(valeur: Option<&str>) -> Result<u32, Error> {
    let n = valeur
        .filter(|s| !s.is_empty())
        .unwrap_or("2048")
        .parse::<u32>()
        .ok();
    n.filter(|v| (1..=1_000_000).contains(v))
        .ok_or_else(|| "WEBMAIL_CHANGE_RETENTION doit être un entier de 1 à 1000000.".into())
}

pub(super) fn appliquer(db: &mut Connection, limite: u32) -> rusqlite::Result<()> {
    let tx = db.transaction()?;
    if tx.execute(
        "UPDATE change_retention SET revisions=?1 WHERE id=1 AND revisions!=?1",
        [limite],
    )? > 0
    {
        for table in ["change_items", "change_revisions"] {
            // Une baisse du seuil prend effet aussi pour les comptes inactifs.
            let sql = format!(
                "DELETE FROM {table} WHERE revision<=(SELECT revision FROM account_revisions r WHERE r.account_id={table}.account_id)-?1"
            );
            tx.execute(&sql, [limite])?;
        }
    }
    tx.commit()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn duree_bornee_en_nombre_de_revisions() {
        for (valeur, n) in [
            (None, 2048),
            (Some(""), 2048),
            (Some("1"), 1),
            (Some("1000000"), 1000000),
        ] {
            assert_eq!(config(valeur).unwrap(), n);
        }
        for valeur in ["0", "-1", "1000001", "aucune"] {
            assert!(config(Some(valeur)).is_err());
        }
    }
}
