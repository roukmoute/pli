use super::{
    Example, Problem, World, example_value, expect,
    navigation::{commande_navigation, observer},
    parameter,
};

mod parcours;
use parcours::{BOITE, DEPLACEMENT_SELECTION, ENVOI, GESTE, MESURES, PARCOURS, REPRISES};

impl World {
    /// La sonde d’un parcours, à qui l’exemple prête sa fausse API Infomaniak.
    fn sonde(&self, script: &str) -> tokio::process::Command {
        let mut commande = commande_navigation(script, self.address);
        if let Some(api) = &self.fausse_api {
            commande.env("PLI_FAUSSE_API", api);
        }
        // La base de l’exemple, pour les sondes qui y avancent le temps, et un fichier
        // d’échange entre les sondes d’un même exemple, qu’une restauration épargne.
        if let Some((dossier, _)) = &self.recordings {
            commande.env("PLI_BASE_RECETTE", dossier.join("webmail.db"));
            commande.env("PLI_ECHANGE", dossier.join("echange.json"));
        }
        commande
    }

    fn ecriture_recette(&self, sql: &str) -> Result<(), Problem> {
        let (dir, _) = self
            .recordings
            .as_ref()
            .ok_or_else(|| Problem::infra("Base de recette absente."))?;
        let db = rusqlite::Connection::open_with_flags(
            dir.join("webmail.db"),
            rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE,
        )
        .map_err(Problem::infra)?;
        db.execute_batch(sql).map_err(Problem::infra)
    }

    async fn reprendre_envoi(&mut self) -> Result<(), Problem> {
        let (adresse, id): (String, String) = self
            .database()?
            .query_row(
                "SELECT sender,id FROM outbox WHERE state='accepte'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(Problem::infra)?;
        self.restart_service().await?;
        self.ecriture_recette("DROP TRIGGER classement_interrompu")?;
        let mut sonde = commande_navigation(ENVOI, self.address);
        sonde.arg("--reprendre").arg(adresse).arg(id);
        self.lecture
            .extend(observer::<std::collections::BTreeMap<String, u32>>(&mut sonde).await?);
        Ok(())
    }
    async fn reprendre_parcours(&mut self, sonde: &str) -> Result<(), Problem> {
        let boite = *self
            .lecture
            .get("boite")
            .ok_or_else(|| Problem::infra("Boîte jetable du parcours absente."))?;
        self.restart_service().await?;
        let mut commande = commande_navigation(sonde, self.address);
        commande.arg("--reprendre").arg(boite.to_string());
        self.lecture
            .extend(observer::<std::collections::BTreeMap<String, u32>>(&mut commande).await?);
        Ok(())
    }

    pub(super) async fn depart_step(
        &mut self,
        texte: &str,
        exemple: &Example,
    ) -> Result<bool, Problem> {
        if texte == "une panne temporaire empêche de confirmer le classement dans Envoyés" {
            self.ecriture_recette("CREATE TRIGGER classement_interrompu BEFORE UPDATE OF state ON outbox
                WHEN NEW.state='classe' BEGIN SELECT RAISE(ABORT,'classement interrompu par la recette'); END;")?;
            return Ok(true);
        }
        if texte == "le webmail redémarre après acceptation SMTP et reprend le classement" {
            self.reprendre_envoi().await?;
            return Ok(true);
        }
        if texte == BOITE {
            // Le relais du banc retire la dernière lettre du premier déplacement demandé.
            self.attach_test_mailbox(&["--deplacement"]).await?;
            return Ok(true);
        }
        if let Some(&(_, sonde)) = REPRISES.iter().find(|&&(etape, _)| etape == texte) {
            self.reprendre_parcours(sonde).await?;
            return Ok(true);
        }
        if texte == GESTE {
            let boite = self
                .screener_bench
                .as_ref()
                .ok_or_else(|| Problem::infra("Boîte de déplacement absente."))?;
            let mut sonde = commande_navigation(DEPLACEMENT_SELECTION, self.address);
            sonde.arg(&boite.address);
            self.lecture = observer(&mut sonde).await?;
            return Ok(true);
        }
        for &(parcours, sonde) in PARCOURS {
            if texte == parcours {
                self.lecture = observer(&mut self.sonde(sonde)).await?;
                return Ok(true);
            }
        }
        for &(debut, fin, mesure) in MESURES {
            if let Some(cle) = texte.strip_suffix(fin).and_then(|s| parameter(s, debut)) {
                let valeur = self
                    .lecture
                    .get(mesure)
                    .ok_or_else(|| Problem::Step("Observation du navigateur absente.".into()))?;
                expect(valeur.to_string().as_str(), example_value(exemple, cle)?)?;
                return Ok(true);
            }
        }
        Ok(false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn la_coupure_conserve_le_recu_accepte_jusqu_au_redemarrage() {
        let mut world = World::new("127.0.0.1:1".parse().unwrap()).unwrap();
        let etape = "une panne temporaire empêche de confirmer le classement dans Envoyés";
        assert!(world.depart_step(etape, &Example::new()).await.is_err());
        let dir = tempfile::tempdir().unwrap();
        let db = rusqlite::Connection::open(dir.path().join("webmail.db")).unwrap();
        db.execute_batch(
            "CREATE TABLE outbox(id TEXT,sender TEXT,state TEXT);
            INSERT INTO outbox VALUES('recu','alice@recette.test','en_attente')",
        )
        .unwrap();
        world.recordings = Some((dir.path().into(), dir.path().join("log")));
        assert!(world.depart_step(etape, &Example::new()).await.unwrap());
        assert!(world.reprendre_envoi().await.is_err());
        db.execute_batch("UPDATE outbox SET state='accepte'")
            .unwrap();
        assert!(
            db.execute_batch("UPDATE outbox SET state='classe'")
                .is_err()
        );
        assert!(world.reprendre_envoi().await.is_err());
        assert_eq!(
            db.query_row("SELECT state FROM outbox", [], |r| r.get::<_, String>(0))
                .unwrap(),
            "accepte"
        );
    }

    #[test]
    fn prete_la_fausse_api_de_l_exemple_a_chaque_sonde() {
        let mut world = World::new("127.0.0.1:1".parse().unwrap()).unwrap();
        let api = |world: &World| {
            world
                .sonde("sonde.mjs")
                .as_std()
                .get_envs()
                .find(|(nom, _)| *nom == "PLI_FAUSSE_API")
                .and_then(|(_, valeur)| valeur.map(|v| v.to_owned()))
        };
        assert_eq!(api(&world), None);
        world.fausse_api = Some("http://127.0.0.1:9".into());
        assert_eq!(api(&world), Some("http://127.0.0.1:9".into()));
        let commande = world.sonde("sonde.mjs");
        let arguments: Vec<_> = commande.as_std().get_args().collect();
        assert_eq!(arguments, ["sonde.mjs", "http://127.0.0.1:1"]);
    }

    #[test]
    fn prete_la_base_de_l_exemple_a_chaque_sonde() {
        let mut world = World::new("127.0.0.1:1".parse().unwrap()).unwrap();
        let base = |world: &World| {
            world
                .sonde("sonde.mjs")
                .as_std()
                .get_envs()
                .find(|(nom, _)| *nom == "PLI_BASE_RECETTE")
                .and_then(|(_, valeur)| valeur.map(|v| v.to_owned()))
        };
        assert_eq!(base(&world), None);
        world.recordings = Some(("/tmp/exemple".into(), "/tmp/journal".into()));
        assert_eq!(base(&world), Some("/tmp/exemple/webmail.db".into()));
        let echange = world
            .sonde("sonde.mjs")
            .as_std()
            .get_envs()
            .find(|(nom, _)| *nom == "PLI_ECHANGE")
            .and_then(|(_, valeur)| valeur.map(|v| v.to_owned()));
        assert_eq!(echange, Some("/tmp/exemple/echange.json".into()));
    }

    #[tokio::test]
    async fn exige_chaque_mesure_d_un_depart() {
        let mut world = World::new("127.0.0.1:1".parse().unwrap()).unwrap();
        world.response = Some((reqwest::StatusCode::OK, "{}".into()));
        let attendu = |valeur: &str| Example::from([("n".into(), valeur.into())]);
        for &(debut, fin, mesure) in MESURES {
            let etape = format!("{debut}<n>{fin}");
            assert!(world.step(&etape, &attendu("8")).await.is_err(), "{etape}");
            world.lecture.insert(mesure.into(), 8);
            world.step(&etape, &attendu("8")).await.unwrap();
            assert!(world.step(&etape, &attendu("9")).await.is_err(), "{etape}");
            world.lecture.clear();
        }
        let autre = world.depart_step("autre étape", &attendu("8")).await;
        assert!(!autre.unwrap());
        // Sans base de recette ni boîte rattachée, aucun des deux gestes de déplacement n’aboutit.
        for geste in [BOITE, GESTE] {
            assert!(world.depart_step(geste, &attendu("8")).await.is_err());
        }
    }
}
