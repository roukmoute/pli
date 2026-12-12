use std::{
    io::{self, BufRead, Write},
    path::PathBuf,
    process::{Output, Stdio},
    time::{Duration, Instant},
};

use serde::{Deserialize, Serialize};
use tokio::{
    process::Command,
    time::{sleep, timeout},
};

use crate::{ENTRYPOINT, Error, IR_ENV};

#[derive(Deserialize)]
struct Job {
    id: String,
    feature_json: PathBuf,
    generated_dir: PathBuf,
    timeout: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
enum Outcome {
    TestSuccess,
    TestFailure,
    InfrastructureError,
}

#[derive(Serialize)]
struct Reply {
    id: String,
    outcome: Outcome,
    output: String,
    error: String,
    duration: u64,
}

/// Essais et pause du démarrage d’un lanceur encore ouvert en écriture.
const ESSAIS: u32 = 50;
const PAUSE: Duration = Duration::from_millis(20);

/// Un lanceur tout juste écrit peut rester ouvert en écriture le temps qu’un processus, né
/// d’un autre fil pendant cette écriture, exécute son propre programme : `execve` refuse
/// alors de le démarrer (ETXTBSY). Le worker réessaie un instant avant de conclure.
async fn demarrer<T>(mut lancer: impl FnMut() -> io::Result<T>) -> io::Result<T> {
    for _ in 1..ESSAIS {
        match lancer() {
            Err(e) if e.kind() == io::ErrorKind::ExecutableFileBusy => sleep(PAUSE).await,
            demarre => return demarre,
        }
    }
    lancer()
}

async fn launch(job: &Job) -> Result<Output, Error> {
    let limite_du_parcours = std::env::var("PLI_APS_WORKER_TIMEOUT").ok();
    let limit = humantime::parse_duration(
        job.timeout
            .as_deref()
            .or(limite_du_parcours.as_deref())
            .unwrap_or("30s"),
    )?;
    let mut command = Command::new(job.generated_dir.join(ENTRYPOINT));
    command
        .env(IR_ENV, &job.feature_json)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let parcours = async { demarrer(|| command.spawn()).await?.wait_with_output().await };
    Ok(timeout(limit, parcours)
        .await
        .map_err(|_| format!("Délai dépassé ({limit:?})"))??)
}

async fn reply(job: Job) -> Reply {
    let start = Instant::now();
    let (outcome, output, error) = match launch(&job).await {
        Ok(result) => {
            let output = format!(
                "{}{}",
                String::from_utf8_lossy(&result.stdout),
                String::from_utf8_lossy(&result.stderr)
            );
            match result.status.code() {
                Some(0) => (Outcome::TestSuccess, output, String::new()),
                Some(1) => (Outcome::TestFailure, output, String::new()),
                _ => (
                    Outcome::InfrastructureError,
                    output,
                    format!("Arrêt du lanceur ({})", result.status),
                ),
            }
        }
        Err(e) => (Outcome::InfrastructureError, String::new(), e.to_string()),
    };
    Reply {
        id: job.id,
        outcome,
        output,
        error,
        duration: start.elapsed().as_nanos() as u64,
    }
}

pub async fn serve(input: impl BufRead, mut output: impl Write) -> Result<(), Error> {
    for line in input.lines() {
        let job = serde_json::from_str(&line?)?;
        serde_json::to_writer(&mut output, &reply(job).await)?;
        writeln!(output)?;
        output.flush()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::{fs, os::unix::fs::PermissionsExt, time::Duration};

    use serde_json::{Value, json};

    use super::*;

    #[tokio::test]
    async fn answers_success_failure_and_infrastructure_jobs_on_the_same_stream()
    -> Result<(), Error> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("run");
        fs::write(
            &path,
            "#!/bin/sh\necho \"IR=$PLI_ACCEPTANCE_IR\"\necho diagnostic >&2\nexit \"$PLI_ACCEPTANCE_IR\"\n",
        )?;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755))?;
        let mut jobs = Vec::new();
        for (id, folder) in [
            ("0", dir.path()),
            ("1", dir.path()),
            ("2", dir.path()),
            ("3", &dir.path().join("absent")),
        ] {
            writeln!(
                jobs,
                "{}",
                json!({"id":id,"generated_dir":folder,"feature_json":id})
            )?;
        }
        let mut output = Vec::new();
        serve(jobs.as_slice(), &mut output).await?;
        let responses: Vec<Value> = serde_json::Deserializer::from_slice(&output)
            .into_iter()
            .collect::<Result<_, _>>()?;
        assert_eq!(responses.len(), 4);
        for (i, outcome) in [
            "test_success",
            "test_failure",
            "infrastructure_error",
            "infrastructure_error",
        ]
        .iter()
        .enumerate()
        {
            // Un échec montre la réponse entière du worker, erreur du lanceur comprise.
            let r = &responses[i];
            assert_eq!(r["id"], i.to_string(), "{r}");
            assert_eq!(r["outcome"], *outcome, "{r}");
            assert!(r["duration"].is_u64(), "{r}");
            if i < 3 {
                assert_eq!(r["output"], format!("IR={i}\ndiagnostic\n"), "{r}");
            }
            assert_eq!(r["error"] == "", i < 2, "{r}");
        }
        Ok(())
    }

    /// Compte les démarrages tentés quand chacun échoue avec `erreur`.
    async fn essais_sur(erreur: io::ErrorKind) -> (u32, io::ErrorKind) {
        let mut essais = 0;
        let refus = demarrer(|| -> io::Result<()> {
            essais += 1;
            Err(erreur.into())
        })
        .await
        .unwrap_err();
        (essais, refus.kind())
    }

    #[tokio::test]
    async fn reessaie_le_seul_lanceur_occupe_puis_rend_sa_derniere_erreur() {
        use io::ErrorKind::{ExecutableFileBusy, NotFound};
        assert_eq!(
            essais_sur(ExecutableFileBusy).await,
            (ESSAIS, ExecutableFileBusy)
        );
        assert_eq!(essais_sur(NotFound).await, (1, NotFound));
    }

    #[tokio::test]
    async fn attend_un_lanceur_encore_ouvert_en_ecriture_puis_dit_la_vraie_cause()
    -> Result<(), Error> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("run");
        let mut ecriture = fs::File::create(&path)?;
        ecriture.write_all(b"#!/bin/sh\nexit 0\n")?;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755))?;
        let job = |id: &str| Job {
            id: id.into(),
            generated_dir: dir.path().into(),
            feature_json: "x".into(),
            timeout: Some("5s".into()),
        };
        // Encore ouvert en écriture, le lanceur ne démarre pas : le worker attend sa fermeture.
        let fermeture = tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(100)).await;
            drop(ecriture);
        });
        let lance = reply(job("0")).await;
        fermeture.await?;
        assert!(
            matches!(lance.outcome, Outcome::TestSuccess),
            "{}",
            lance.error
        );
        // Toujours ouvert après les essais, il est refusé avec sa cause, avant le délai.
        let _garde = fs::OpenOptions::new().write(true).open(&path)?;
        let refus = reply(job("1")).await;
        assert!(matches!(refus.outcome, Outcome::InfrastructureError));
        assert!(refus.error.contains("os error 26"), "{}", refus.error);
        Ok(())
    }

    #[tokio::test]
    async fn timeout_stops_the_test_process_and_reports_an_infrastructure_error()
    -> Result<(), Error> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("run");
        let pid_file = dir.path().join("pid");
        fs::write(
            &path,
            "#!/bin/sh\necho $$ > \"$PLI_ACCEPTANCE_IR\"\nexec sleep 5\n",
        )?;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755))?;
        let result = reply(Job {
            id: "m1".into(),
            generated_dir: dir.path().into(),
            feature_json: pid_file.clone(),
            timeout: Some("300ms".into()),
        })
        .await;
        // Un lanceur qui ne démarre pas montre sa cause plutôt qu’un délai.
        assert!(
            matches!(result.outcome, Outcome::InfrastructureError),
            "{}",
            result.error
        );
        assert!(result.error.contains("Délai dépassé"), "{}", result.error);
        let pid = fs::read_to_string(pid_file)?;
        timeout(Duration::from_secs(2), async {
            while Command::new("kill")
                .args(["-0", pid.trim()])
                .output()
                .await?
                .status
                .success()
            {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
            Ok::<_, std::io::Error>(())
        })
        .await??;
        Ok(())
    }
}
