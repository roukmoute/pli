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
    use crate::test_support::{BOITES_DE_TEST, TestApp};
    use rusqlite::hooks::{AuthAction, AuthContext, Authorization};

    #[test]
    fn un_seuil_reduit_purge_les_comptes_inactifs_une_seule_fois() -> Result<(), Error> {
        let app = TestApp::new()?;
        let mut db = app.db.writer()?;
        db.execute_batch(BOITES_DE_TEST)?;
        for _ in 0..4 {
            db.execute_batch(
                "INSERT INTO change_items SELECT account_id,revision+1,'reception','lettre' FROM account_revisions;
                 UPDATE account_revisions SET revision=revision+1;"
            )?;
        }

        appliquer(&mut db, 2)?;
        for table in ["change_items", "change_revisions"] {
            let sql = format!(
                "SELECT j.account_id,group_concat(r.revision-j.revision, ',' ORDER BY j.revision)
                               FROM {table} j JOIN account_revisions r USING(account_id)
                               GROUP BY j.account_id ORDER BY j.account_id"
            );
            let comptes = db
                .prepare(&sql)?
                .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            assert_eq!(comptes, [(1, "1,0".to_owned()), (2, "1,0".to_owned())]);
        }

        // Un redémarrage avec le même seuil ne parcourt aucun des deux journaux.
        db.authorizer(Some(|action: AuthContext<'_>| match action.action {
            AuthAction::Read {
                table_name: "change_items" | "change_revisions",
                ..
            } => Authorization::Deny,
            _ => Authorization::Allow,
        }))?;
        appliquer(&mut db, 2)?;
        Ok(())
    }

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
