//! Une instance neuve peut démarrer sans secret fourni par l’exploitant.
use super::secret::Token;
use crate::Error;
use rusqlite::Connection;
use std::{
    fs,
    io::{ErrorKind, Write},
    path::Path,
};

pub(super) fn charger(
    dossier: &Path,
    db: &Connection,
    fournie: Option<String>,
) -> Result<String, Error> {
    let fichier = dossier.join("pli.key");
    let fournie = fournie.filter(|s| !s.is_empty());
    match fs::read_to_string(&fichier) {
        Ok(contenu) => {
            let cle = contenu.trim();
            if Token::parse(cle).is_none() || fournie.is_some_and(|s| !s.eq_ignore_ascii_case(cle))
            {
                return Err(
                    "Clé locale de Pli invalide ou différente de WEBMAIL_SECRET_KEY.".into(),
                );
            }
            return Ok(cle.into());
        }
        Err(e) if e.kind() == ErrorKind::NotFound => (),
        Err(e) => return Err(e.into()),
    }
    if let Some(cle) = fournie {
        return Ok(cle);
    }
    if db.query_row(
        "SELECT EXISTS(SELECT 1 FROM accounts) OR EXISTS(SELECT 1 FROM federation_provider)",
        [],
        |r| r.get::<_, bool>(0),
    )? {
        return Err(
            "Restaurez pli.key ou la clé WEBMAIL_SECRET_KEY d’origine avant de démarrer.".into(),
        );
    }
    let cle = Token::generate()?.encode();
    let mut options = fs::OpenOptions::new();
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut sortie = options.create_new(true).write(true).open(fichier)?;
    sortie.write_all(cle.as_bytes())?;
    sortie.sync_all()?;
    Ok(cle)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{BOITES_DE_TEST, TestApp};

    #[test]
    fn ne_remplace_jamais_une_cle_existante_ou_perdue() -> Result<(), Error> {
        let app = TestApp::new()?;
        let path = app.dossier().join("pli.key");
        let charger = |s| charger(app.dossier(), &*app.db.reader()?, s);
        let ancienne = "aa".repeat(32);
        assert_eq!(charger(Some(ancienne.clone()))?, ancienne);
        assert!(!path.exists());
        let cle = charger(Some(String::new()))?;
        assert!(Token::parse(&cle).is_some());
        #[cfg(unix)]
        assert_eq!(
            std::os::unix::fs::MetadataExt::mode(&path.metadata()?) & 0o777,
            0o600
        );
        app.db.writer()?.execute_batch(BOITES_DE_TEST)?;
        assert_eq!(charger(None)?, cle);
        assert_eq!(charger(Some(cle.clone()))?, cle);
        assert!(charger(Some(ancienne.clone())).is_err());
        assert_eq!(fs::read_to_string(&path)?, cle);
        fs::write(&path, "")?;
        assert!(charger(None).is_err());
        fs::remove_file(&path)?;
        assert!(charger(None).is_err());
        assert!(!path.exists());
        assert_eq!(charger(Some(ancienne.clone()))?, ancienne);
        fs::create_dir(&path)?;
        assert!(charger(None).is_err());
        Ok(())
    }
}
