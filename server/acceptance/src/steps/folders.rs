use rusqlite::{Connection, OpenFlags};
use serde_json::Value;

use super::{Example, Problem, World, example_value, expect, parameter};

impl World {
    pub(super) fn database(&self) -> Result<Connection, Problem> {
        let (directory, _) = self
            .recordings
            .as_ref()
            .ok_or_else(|| Problem::infra("Base de recette absente."))?;
        Connection::open_with_flags(
            directory.join("webmail.db"),
            OpenFlags::SQLITE_OPEN_READ_ONLY,
        )
        .map_err(Problem::infra)
    }

    fn alice_marker(&self) -> Result<(u32, u32), Problem> {
        self.database()?.query_row(
            "SELECT m.uidvalidity, m.uidnext FROM inbox_markers m JOIN accounts a ON a.id=m.account_id
             WHERE a.address='alice@recette.test'", [], |r| Ok((r.get(0)?, r.get(1)?))
        ).map_err(|_| Problem::Step("Repère de réception d’Alice absent.".into()))
    }

    fn observe_first_marker(&self) -> Result<(), Problem> {
        let (dir, _) = self
            .recordings
            .as_ref()
            .ok_or_else(|| Problem::infra("Base de recette absente."))?;
        Connection::open(dir.join("webmail.db")).map_err(Problem::infra)?.execute_batch(
            "CREATE TABLE messages_au_rattachement(account_id INTEGER PRIMARY KEY, total INTEGER);
             CREATE TRIGGER relever_import AFTER INSERT ON inbox_markers BEGIN
               INSERT INTO messages_au_rattachement SELECT NEW.account_id, count(*) FROM messages
                 WHERE account_id=NEW.account_id;
             END;"
        ).map_err(Problem::infra)
    }

    pub(super) async fn restart_service(&mut self) -> Result<(), Problem> {
        self.restart_service_avec(None).await
    }

    /// Relance le service ; `entre` se fait service arrêté, avant son redémarrage.
    pub(super) async fn restart_service_avec(
        &mut self,
        entre: Option<crate::runtime::Entre>,
    ) -> Result<(), Problem> {
        let (reponse, address) = tokio::sync::oneshot::channel();
        self.restart
            .as_ref()
            .ok_or_else(|| Problem::infra("Service de recette absent."))?
            .send(crate::runtime::Restart { entre, reponse })
            .await
            .map_err(|_| Problem::infra("Service de recette arrêté."))?;
        self.address = address.await.map_err(Problem::infra)?;
        Ok(())
    }

    pub(super) async fn folder_step(&mut self, text: &str, row: &Example) -> Result<bool, Problem> {
        let query = match text {
            "le nombre de messages est relevé à la création du repère" => {
                self.observe_first_marker()?;
                return Ok(true);
            }
            "je consulte les dossiers de ma boîte" => String::new(),
            "Bob consulte les dossiers en indiquant le compte d’Alice" => {
                format!("?account_id={}", self.session.alice_id()?)
            }
            "le service redémarre et je retrouve mes dossiers" => {
                self.restart_service().await?;
                String::new()
            }
            _ => return self.folder_assertion(text, row),
        };
        self.read_current(format!("http://{}/api/v1/folders{query}", self.address))
            .await?;
        Ok(true)
    }

    fn folder_assertion(&mut self, text: &str, row: &Example) -> Result<bool, Problem> {
        let (prefix, _) = text.split_once('<').unwrap_or((text, ""));
        let value = match prefix {
            "le dossier des envoyés est " => paths(&self.json()?, Some("sent"))?,
            "le dossier de la corbeille est " => paths(&self.json()?, Some("trash"))?,
            "le dossier des archives est " => paths(&self.json()?, Some("archive"))?,
            "les dossiers personnels sont " => paths(&self.json()?, Some("personnel"))?,
            "les chemins des dossiers consultables sont " => paths(&self.json()?, None)?,
            "le prochain numéro de réception au rattachement est " => {
                let marker = self.alice_marker()?;
                self.initial_marker = Some(marker);
                marker.1.to_string()
            }
            "le nombre de messages déjà importés est " => self.database()?.query_row(
                "SELECT total FROM messages_au_rattachement m JOIN accounts a ON a.id=m.account_id
                 WHERE a.address='alice@recette.test'", [], |r| r.get::<_, u32>(0)).map_err(Problem::infra)?.to_string(),
            "le repère de réception depuis le rattachement est " => {
                let first = self
                    .initial_marker
                    .ok_or_else(|| Problem::Step("Premier repère absent.".into()))?;
                if self.alice_marker()? == first {
                    "identique"
                } else {
                    "modifié"
                }
                .into()
            }
            _ => return Ok(false),
        };
        let key = parameter(text, prefix)
            .ok_or_else(|| Problem::Step("Paramètre de dossier absent.".into()))?;
        expect(value.as_str(), example_value(row, key)?)?;
        Ok(true)
    }
}

fn paths(body: &Value, role: Option<&str>) -> Result<String, Problem> {
    let folders = body["folders"]
        .as_array()
        .ok_or_else(|| Problem::Step("Liste des dossiers absente.".into()))?;
    let mut paths = Vec::new();
    for folder in folders {
        let actual = folder
            .get("role")
            .ok_or_else(|| Problem::Step("Rôle du dossier absent.".into()))?;
        let actual = match actual {
            Value::String(role) => role.as_str(),
            Value::Null => "personnel",
            _ => return Err(Problem::Step("Rôle de dossier illisible.".into())),
        };
        if role.is_none_or(|role| actual == role) {
            paths.push(
                folder["path"]
                    .as_str()
                    .ok_or_else(|| Problem::Step("Chemin du dossier absent.".into()))?,
            );
        }
    }
    paths.sort_unstable();
    Ok(paths.join(","))
}

#[cfg(test)]
mod tests {
    use super::*;
    use reqwest::StatusCode;
    use serde_json::json;

    #[tokio::test]
    async fn folder_steps_compare_the_cookie_response_and_the_committed_marker() {
        let dir = tempfile::tempdir().unwrap();
        let db = Connection::open(dir.path().join("webmail.db")).unwrap();
        db.execute_batch("CREATE TABLE accounts(id, address); INSERT INTO accounts VALUES(3,'alice@recette.test');
            CREATE TABLE inbox_markers(account_id,uidvalidity,uidnext); CREATE TABLE messages(account_id);").unwrap();
        let body = json!({"folders":[{"path":"P", "role":"trash"},{"path":"A", "role":null},{"path":"E", "role":"sent"},{"path":"R", "role":"archive"}]});
        let mut world = World::new("127.0.0.1:1".parse().unwrap()).unwrap();
        world.recordings = Some((dir.path().into(), dir.path().join("log")));
        world.response = Some((StatusCode::OK, body.to_string()));
        assert!(
            world
                .folder_step(
                    "le nombre de messages est relevé à la création du repère",
                    &Example::new()
                )
                .await
                .unwrap()
        );
        db.execute_batch(
            "INSERT INTO inbox_markers VALUES(3,19,25); INSERT INTO messages VALUES(3),(4);",
        )
        .unwrap();
        for (prefix, expected) in [
            ("le dossier des envoyés est ", "E"),
            ("le dossier de la corbeille est ", "P"),
            ("le dossier des archives est ", "R"),
            ("les dossiers personnels sont ", "A"),
            ("les chemins des dossiers consultables sont ", "A,E,P,R"),
            ("le prochain numéro de réception au rattachement est ", "25"),
            ("le nombre de messages déjà importés est ", "0"),
            (
                "le repère de réception depuis le rattachement est ",
                "identique",
            ),
        ] {
            for (value, passes) in [(expected, true), ("autre", false)] {
                let row = Example::from([("attendu".into(), value.into())]);
                let result = world.folder_step(&format!("{prefix}<attendu>"), &row).await;
                assert_eq!(matches!(result, Ok(true)), passes, "{prefix}{value}");
            }
        }
        db.execute_batch("UPDATE inbox_markers SET uidvalidity=20;")
            .unwrap();
        let expected = Example::from([("repere".into(), "identique".into())]);
        assert!(
            world
                .folder_step(
                    "le repère de réception depuis le rattachement est <repere>",
                    &expected
                )
                .await
                .is_err()
        );
        for invalid in [
            json!({}),
            json!({"folders":[{}]}),
            json!({"folders":[{"role":3}]}),
            json!({"folders":[{"role":null}]}),
        ] {
            assert!(paths(&invalid, None).is_err());
        }
    }
}
