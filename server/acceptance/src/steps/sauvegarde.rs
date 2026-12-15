//! Étapes de la carte « Sauvegarder, restaurer et migrer le schéma » : la sauvegarde à chaud
//! de l’instance de l’exemple, sa restauration sur l’instance vidée, service arrêté, la
//! migration de la base figée et le refus d’un schéma plus récent que le programme.
use std::{fs, io, path::Path};

use webmail_server::sauvegarde;

use super::{Problem, World};
use crate::Error;

/// La base figée au schéma 35, que la migration mène au schéma courant.
const BASE_FIGEE: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../tests/fixtures/base-v035.db"
);

fn echec(e: impl std::fmt::Display) -> Problem {
    Problem::Step(e.to_string())
}

/// Efface un fichier ou un dossier, s’il existe.
fn effacer(chemin: &Path) -> io::Result<()> {
    let effacement = if chemin.is_dir() {
        fs::remove_dir_all(chemin)
    } else {
        fs::remove_file(chemin)
    };
    match effacement {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

/// Vide l’instance de sa base et de ses fichiers, puis y restaure la sauvegarde.
fn vider_puis_restaurer(sauvegarde: &Path, donnees: &Path) -> Result<(), Error> {
    for nom in ["webmail.db", "webmail.db-wal", "webmail.db-shm", "files"] {
        effacer(&donnees.join(nom))?;
    }
    sauvegarde::restaurer(sauvegarde, donnees)?;
    Ok(())
}

impl World {
    pub(super) async fn sauvegarde_step(&mut self, text: &str) -> Result<bool, Problem> {
        match text {
            "je sauvegarde l’instance à chaud, la vide puis la restaure" => {
                self.sauvegarder_vider_restaurer().await?;
            }
            "je migre la base figée du schéma 35 jusqu’au schéma courant" => {
                self.migrer_la_base_figee()?;
            }
            "je restaure, sur une instance vierge, une sauvegarde d’un schéma plus récent que le programme" =>
            {
                self.restaurer_un_schema_plus_recent()?;
            }
            _ => return Ok(false),
        }
        Ok(true)
    }

    fn donnees_de_l_exemple(&self) -> Result<std::path::PathBuf, Problem> {
        self.recordings
            .as_ref()
            .map(|(dossier, _)| dossier.clone())
            .ok_or_else(|| Problem::infra("Instance de recette absente."))
    }

    /// La sauvegarde se prend service en marche ; la restauration se fait service arrêté,
    /// sur l’instance vidée de sa base et de ses fichiers.
    async fn sauvegarder_vider_restaurer(&mut self) -> Result<(), Problem> {
        let donnees = self.donnees_de_l_exemple()?;
        let sauvegarde = tempfile::tempdir().map_err(Problem::infra)?;
        sauvegarde::sauvegarder(&donnees, sauvegarde.path()).map_err(echec)?;
        let entre: crate::runtime::Entre =
            Box::new(move || vider_puis_restaurer(sauvegarde.path(), &donnees));
        self.restart_service_avec(Some(entre)).await
    }

    fn migrer_la_base_figee(&mut self) -> Result<(), Problem> {
        let dossier = tempfile::tempdir().map_err(Problem::infra)?;
        let base = dossier.path().join("webmail.db");
        fs::copy(BASE_FIGEE, &base).map_err(Problem::infra)?;
        let atteinte = sauvegarde::migrer(dossier.path()).map_err(echec)?;
        let courante = sauvegarde::version_courante().map_err(Problem::infra)?;
        let db = rusqlite::Connection::open(&base).map_err(Problem::infra)?;
        let compter = |sql: &str| -> Result<u32, Problem> {
            db.query_row(sql, [], |l| l.get(0)).map_err(Problem::infra)
        };
        self.lecture = [
            ("schema", u32::from(atteinte == courante)),
            (
                "brouillons",
                compter("SELECT count(*) FROM drafts WHERE subject='Brouillon figé'")?,
            ),
            (
                "refus",
                compter("SELECT count(*) FROM sender_decisions WHERE state='refuse'")?,
            ),
            (
                "envois",
                compter("SELECT count(*) FROM outbox WHERE state='accepte'")?,
            ),
            ("piles", compter("SELECT count(*) FROM thread_marks")?),
        ]
        .into_iter()
        .map(|(cle, valeur)| (cle.to_owned(), valeur))
        .collect();
        Ok(())
    }

    /// Une sauvegarde de l’instance, dont le manifeste annonce le schéma suivant.
    fn restaurer_un_schema_plus_recent(&mut self) -> Result<(), Problem> {
        let donnees = self.donnees_de_l_exemple()?;
        let sauvegarde = tempfile::tempdir().map_err(Problem::infra)?;
        sauvegarde::sauvegarder(&donnees, sauvegarde.path()).map_err(echec)?;
        let courante = sauvegarde::version_courante().map_err(Problem::infra)?;
        let chemin = sauvegarde.path().join("manifeste.json");
        let mut manifeste: serde_json::Value =
            serde_json::from_slice(&fs::read(&chemin).map_err(Problem::infra)?)
                .map_err(Problem::infra)?;
        manifeste["schema"] = (courante + 1).into();
        fs::write(&chemin, manifeste.to_string()).map_err(Problem::infra)?;
        let vierge = tempfile::tempdir().map_err(Problem::infra)?;
        let refus = sauvegarde::restaurer(sauvegarde.path(), vierge.path())
            .err()
            .map(|e| e.to_string())
            .unwrap_or_default();
        let nomme = refus.contains(&format!(
            "plus récent ({}) que ce programme ({courante})",
            courante + 1
        ));
        let intacte = !vierge.path().join("webmail.db").exists();
        self.lecture = [
            ("refuse", u32::from(nomme)),
            ("intacte", u32::from(intacte)),
        ]
        .into_iter()
        .map(|(cle, valeur)| (cle.to_owned(), valeur))
        .collect();
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use super::*;

    fn monde() -> World {
        World::new("127.0.0.1:1".parse().unwrap()).unwrap()
    }

    fn lecture(paires: &[(&str, u32)]) -> BTreeMap<String, u32> {
        paires
            .iter()
            .map(|(cle, valeur)| ((*cle).to_owned(), *valeur))
            .collect()
    }

    /// Une instance réduite à une base d’une table, qui garde `valeur`.
    fn base(donnees: &Path, valeur: &str) {
        let db = rusqlite::Connection::open(donnees.join("webmail.db")).unwrap();
        db.execute_batch("CREATE TABLE IF NOT EXISTS t(x); DELETE FROM t")
            .unwrap();
        db.execute("INSERT INTO t VALUES(?1)", [valeur]).unwrap();
    }

    #[tokio::test]
    async fn migre_la_base_figee_et_compte_ce_qu_elle_garde() {
        let mut world = monde();
        let etape = "je migre la base figée du schéma 35 jusqu’au schéma courant";
        // L’étape passe par l’aiguillage de la recette, qui la confie à la sauvegarde.
        world.step(etape, &crate::Example::new()).await.unwrap();
        let attendu = [
            ("brouillons", 1),
            ("envois", 1),
            ("piles", 1),
            ("refus", 1),
            ("schema", 1),
        ];
        assert_eq!(world.lecture, lecture(&attendu));
    }

    #[tokio::test]
    async fn refuse_un_schema_plus_recent_sans_toucher_l_instance_vierge() {
        let mut world = monde();
        let etape = "je restaure, sur une instance vierge, une sauvegarde d’un schéma plus récent que le programme";
        // Sans instance de l’exemple, il n’y a rien à sauvegarder.
        assert!(world.sauvegarde_step(etape).await.is_err());
        let donnees = tempfile::tempdir().unwrap();
        base(donnees.path(), "instance");
        world.recordings = Some((donnees.path().into(), donnees.path().join("journal")));
        assert!(world.sauvegarde_step(etape).await.unwrap());
        assert_eq!(world.lecture, lecture(&[("intacte", 1), ("refuse", 1)]));
        assert!(!world.sauvegarde_step("une autre étape").await.unwrap());
    }

    #[test]
    fn vide_l_instance_puis_y_restaure_la_sauvegarde() {
        let donnees = tempfile::tempdir().unwrap();
        base(donnees.path(), "sauvegardée");
        fs::create_dir_all(donnees.path().join("files/1")).unwrap();
        fs::write(donnees.path().join("files/1/f"), b"contenu").unwrap();
        let copie = tempfile::tempdir().unwrap();
        sauvegarde::sauvegarder(donnees.path(), copie.path()).unwrap();
        // Ce qui change après la sauvegarde disparaît à la restauration.
        base(donnees.path(), "modifiée");
        fs::write(donnees.path().join("files/1/ensuite"), b"x").unwrap();
        vider_puis_restaurer(copie.path(), donnees.path()).unwrap();
        let valeur: String = rusqlite::Connection::open(donnees.path().join("webmail.db"))
            .unwrap()
            .query_row("SELECT x FROM t", [], |l| l.get(0))
            .unwrap();
        assert_eq!(valeur, "sauvegardée");
        assert_eq!(
            fs::read(donnees.path().join("files/1/f")).unwrap(),
            b"contenu"
        );
        assert!(!donnees.path().join("files/1/ensuite").exists());
    }

    #[test]
    fn efface_un_fichier_ou_un_dossier_et_tolere_leur_absence() {
        let dossier = tempfile::tempdir().unwrap();
        let fichier = dossier.path().join("f");
        fs::write(&fichier, b"x").unwrap();
        effacer(&fichier).unwrap();
        assert!(!fichier.exists());
        effacer(&fichier).unwrap();
        let sous_dossier = dossier.path().join("d/e");
        fs::create_dir_all(&sous_dossier).unwrap();
        effacer(&dossier.path().join("d")).unwrap();
        assert!(!dossier.path().join("d").exists());
        // Une autre erreur que l’absence remonte : un fichier ne contient rien.
        fs::write(&fichier, b"x").unwrap();
        assert!(effacer(&fichier.join("dessous")).is_err());
    }
}
