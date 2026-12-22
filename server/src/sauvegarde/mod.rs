//! Sauvegarde et restauration d’une instance. L’hébergeur reste la référence des messages ;
//! ce qui n’existe que dans Pli se sauvegarde : la base, prise à chaud par l’API de
//! sauvegarde en ligne de SQLite, et les fichiers du dossier `files`. Un manifeste donne la
//! version du schéma et l’empreinte de chaque fichier. La clé `WEBMAIL_SECRET_KEY`, qui
//! chiffre les secrets de la base, se garde à part : elle ne va jamais dans la sauvegarde.
//!
//! La restauration demande une instance vierge. Elle vérifie chaque empreinte, refuse un
//! schéma plus récent que le programme, puis migre la base jusqu’au schéma courant. Les
//! sessions ne survivent pas à la restauration, et la copie des règles est relue chez
//! l’hébergeur avant de servir.
#[cfg(test)]
mod tests;

use std::{
    fs, io,
    path::{Path, PathBuf},
    time::Duration,
};

use ring::digest::{Context, SHA256};
use rusqlite::{Connection, backup::Backup};
use serde::{Deserialize, Serialize};

use crate::{Error, db::Database};

/// Version du format du manifeste.
const FORMAT: u32 = 1;
const MANIFESTE: &str = "manifeste.json";
const BASE: &str = "webmail.db";
const FICHIERS: &str = "files";

/// Un fichier de la sauvegarde : son chemin relatif, sa taille et son empreinte SHA-256.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Empreinte {
    pub chemin: String,
    pub taille: u64,
    pub sha256: String,
}

/// Ce que la sauvegarde contient, et pour quel schéma.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Manifeste {
    pub format: u32,
    /// Version du schéma de la base sauvegardée.
    pub schema: u32,
    /// Date de la sauvegarde, en secondes depuis l’époque Unix.
    pub cree_a: u64,
    pub base: Empreinte,
    pub fichiers: Vec<Empreinte>,
}

/// Le condensat SHA-256 de ce qu’on lui écrit.
struct Condensat {
    contexte: Context,
}

impl io::Write for Condensat {
    fn write(&mut self, octets: &[u8]) -> io::Result<usize> {
        self.contexte.update(octets);
        Ok(octets.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// L’empreinte d’un fichier, lu par tranches jusqu’à sa fin.
fn empreinte(chemin: &Path, relatif: String) -> io::Result<Empreinte> {
    let mut condensat = Condensat {
        contexte: Context::new(&SHA256),
    };
    let taille = io::copy(&mut fs::File::open(chemin)?, &mut condensat)?;
    Ok(Empreinte {
        chemin: relatif,
        taille,
        sha256: hex::encode(condensat.contexte.finish()),
    })
}

/// Les fichiers sous `racine`, en chemins relatifs à barres obliques, triés. Un fichier
/// provisoire (`.part`), en cours d’écriture, n’en fait pas partie.
fn fichiers_sous(racine: &Path) -> io::Result<Vec<String>> {
    let mut trouves = Vec::new();
    let mut a_voir = vec![PathBuf::new()];
    while let Some(relatif) = a_voir.pop() {
        let ici = racine.join(&relatif);
        if !ici.is_dir() {
            continue;
        }
        for entree in fs::read_dir(ici)? {
            let entree = entree?;
            let chemin = relatif.join(entree.file_name());
            if entree.file_type()?.is_dir() {
                a_voir.push(chemin);
            } else if chemin.extension().is_none_or(|e| e != "part") {
                trouves.push(chemin.to_string_lossy().replace('\\', "/"));
            }
        }
    }
    trouves.sort();
    Ok(trouves)
}

/// Un dossier absent, ou vide.
fn vide(dossier: &Path) -> io::Result<bool> {
    match fs::read_dir(dossier) {
        Ok(mut entrees) => Ok(entrees.next().is_none()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(true),
        Err(e) => Err(e),
    }
}

/// Sauvegarde l’instance de `donnees` dans `vers`, qui doit être absent ou vide. La base
/// est prise à chaud : le service peut continuer de tourner.
pub fn sauvegarder(donnees: &Path, vers: &Path) -> Result<Manifeste, Error> {
    let source_base = donnees.join(BASE);
    if !source_base.is_file() {
        return Err(format!("Aucune base à sauvegarder dans {}.", donnees.display()).into());
    }
    if !vide(vers)? {
        return Err(format!(
            "{} n’est pas vide : la sauvegarde ne l’écrase pas.",
            vers.display()
        )
        .into());
    }
    fs::create_dir_all(vers)?;
    let source = Connection::open(&source_base)?;
    let mut copie = Connection::open(vers.join(BASE))?;
    Backup::new(&source, &mut copie)?.run_to_completion(256, Duration::from_millis(5), None)?;
    let schema: u32 = copie.query_row("PRAGMA user_version", [], |l| l.get(0))?;
    drop(copie);
    let mut fichiers = Vec::new();
    let racine = donnees.join(FICHIERS);
    for relatif in fichiers_sous(&racine)? {
        let cible = vers.join(FICHIERS).join(&relatif);
        if let Some(dossier) = cible.parent() {
            fs::create_dir_all(dossier)?;
        }
        match fs::copy(racine.join(&relatif), &cible) {
            Ok(_) => fichiers.push(empreinte(&cible, format!("{FICHIERS}/{relatif}"))?),
            // Effacé entre la lecture du dossier et sa copie : sa ligne aussi est partie.
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.into()),
        }
    }
    let manifeste = Manifeste {
        format: FORMAT,
        schema,
        cree_a: std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or_default(),
        base: empreinte(&vers.join(BASE), BASE.into())?,
        fichiers,
    };
    fs::write(vers.join(MANIFESTE), serde_json::to_vec_pretty(&manifeste)?)?;
    Ok(manifeste)
}

/// Lit le manifeste et vérifie chaque empreinte de la sauvegarde.
fn verifier(depuis: &Path) -> Result<Manifeste, Error> {
    let manifeste: Manifeste = serde_json::from_slice(&fs::read(depuis.join(MANIFESTE))?)
        .map_err(|_| "Manifeste de sauvegarde illisible.")?;
    if manifeste.format != FORMAT {
        return Err(format!("Format de sauvegarde inconnu : {}.", manifeste.format).into());
    }
    for attendue in std::iter::once(&manifeste.base).chain(&manifeste.fichiers) {
        let relatif = Path::new(&attendue.chemin);
        let sure = relatif
            .components()
            .all(|c| matches!(c, std::path::Component::Normal(_)));
        if !sure {
            return Err(format!("Chemin refusé dans le manifeste : {}.", attendue.chemin).into());
        }
        let lue = empreinte(&depuis.join(relatif), attendue.chemin.clone())
            .map_err(|_| format!("Fichier manquant dans la sauvegarde : {}.", attendue.chemin))?;
        if &lue != attendue {
            return Err(format!("Sauvegarde altérée : {}.", attendue.chemin).into());
        }
    }
    Ok(manifeste)
}

/// Ce que la restauration remet en état avant le premier service : aucune session ne
/// revit, et la copie des règles attend d’être relue chez l’hébergeur.
fn apres_restauration(db: &Database) -> Result<(), Error> {
    db.writer()?.execute_batch(
        "DELETE FROM sessions;
         DELETE FROM invitations;
         UPDATE sorting_rules SET rules='[]', read_at=NULL;",
    )?;
    Ok(())
}

/// Version du schéma que ce programme sert.
pub fn version_courante() -> Result<u32, Error> {
    crate::db::version_courante()
}

/// Migre la base de `donnees` jusqu’au schéma courant ; rend la version atteinte.
pub fn migrer(donnees: &Path) -> Result<u32, Error> {
    let db = Database::open(donnees)?;
    let version = db
        .reader()?
        .query_row("PRAGMA user_version", [], |l| l.get(0))?;
    Ok(version)
}

/// Les sous-commandes du programme, qui sert l’application quand on n’en donne aucune.
pub const USAGE: &str = "Usage : webmail-server [backup <dossier> | restore <dossier>]";

/// « 1 fichier », « 2 fichiers ».
fn nombre_de_fichiers(nombre: usize) -> String {
    format!("{nombre} fichier{}", if nombre > 1 { "s" } else { "" })
}

/// Exécute la sous-commande `backup <dossier>` ou `restore <dossier>` sur l’instance de
/// `donnees`, et rend son compte rendu. Sans argument, ne fait rien et rend `None` : le
/// programme sert alors l’application.
pub fn commande(arguments: &[String], donnees: &Path) -> Result<Option<String>, Error> {
    match arguments {
        [] => Ok(None),
        [commande, dossier] if commande == "backup" => {
            let manifeste = sauvegarder(donnees, dossier.as_ref())?;
            Ok(Some(format!(
                "Sauvegarde du schéma {} : la base et {} dans {dossier}.",
                manifeste.schema,
                nombre_de_fichiers(manifeste.fichiers.len())
            )))
        }
        [commande, dossier] if commande == "restore" => {
            let manifeste = restaurer(dossier.as_ref(), donnees)?;
            Ok(Some(format!(
                "Restauration du schéma {} : la base et {} dans {}.",
                manifeste.schema,
                nombre_de_fichiers(manifeste.fichiers.len()),
                donnees.display()
            )))
        }
        _ => Err(USAGE.into()),
    }
}

/// Restaure dans `donnees`, qui doit être vierge, la sauvegarde de `depuis`.
pub fn restaurer(depuis: &Path, donnees: &Path) -> Result<Manifeste, Error> {
    let manifeste = verifier(depuis)?;
    let courant = crate::db::version_courante()?;
    if manifeste.schema > courant {
        return Err(format!(
            "Cette sauvegarde vient d’un schéma plus récent ({}) que ce programme ({courant}) : restaurez-la avec une version au moins aussi récente.",
            manifeste.schema
        )
        .into());
    }
    if donnees.join(BASE).exists() || !vide(&donnees.join(FICHIERS))? {
        return Err(format!(
            "La restauration demande une instance vierge : {} contient déjà des données.",
            donnees.display()
        )
        .into());
    }
    fs::create_dir_all(donnees)?;
    for fichier in &manifeste.fichiers {
        let cible = donnees.join(&fichier.chemin);
        if let Some(dossier) = cible.parent() {
            fs::create_dir_all(dossier)?;
        }
        fs::copy(depuis.join(&fichier.chemin), cible)?;
    }
    fs::copy(depuis.join(BASE), donnees.join(BASE))?;
    // L’ouverture migre la base jusqu’au schéma courant.
    let db = Database::open(donnees)?;
    apres_restauration(&db)?;
    Ok(manifeste)
}
