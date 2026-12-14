//! Client de l’API kDrive d’Infomaniak, sur le même hôte que l’API des boîtes : lire un
//! kDrive (`/2/drive/{drive}`), lister un dossier (`/3/drive/{drive}/files/{dossier}/files`,
//! paginé par curseur ; la racine a l’identifiant 1), lire un fichier
//! (`/3/drive/{drive}/files/{fichier}`) et le télécharger
//! (`/2/drive/{drive}/files/{fichier}/download`, éventuellement par une redirection).
use std::path::Path;

use hyper::Method;
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use serde::Deserialize;

use super::{Api, Refus, donnee, transport};

/// Éléments demandés par page de dossier.
const PAR_PAGE: u32 = 200;

/// Un kDrive, tel que l’API le décrit.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub struct DriveKdrive {
    pub id: i64,
    pub name: String,
}

/// Un élément d’un dossier : un dossier (`dir`) ou un fichier (`file`), avec sa taille en
/// octets, son type et l’état de son analyse antivirus.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub struct ElementKdrive {
    pub id: i64,
    pub name: String,
    #[serde(rename = "type")]
    pub genre: String,
    #[serde(default)]
    pub size: Option<u64>,
    #[serde(default)]
    pub mime_type: Option<String>,
    #[serde(default)]
    pub scan_status: Option<String>,
}

impl ElementKdrive {
    pub fn est_dossier(&self) -> bool {
        self.genre == "dir"
    }

    /// Un fichier que l’antivirus d’Infomaniak a signalé.
    pub fn signale(&self) -> bool {
        matches!(self.scan_status.as_deref(), Some("infected" | "pua"))
    }
}

/// Une page d’un dossier, et le curseur de la suivante s’il y en a une.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PageKdrive {
    pub elements: Vec<ElementKdrive>,
    pub suite: Option<String>,
}

/// La liste d’un dossier porte son curseur à côté de ses données.
#[derive(Deserialize)]
struct Liste {
    data: Vec<ElementKdrive>,
    #[serde(default)]
    cursor: Option<String>,
    #[serde(default)]
    has_more: bool,
}

/// Un kDrive vu par l’utilisateur du jeton.
pub struct Kdrive<'a> {
    api: &'a Api,
    drive: i64,
    jeton: &'a str,
}

impl Api {
    pub(crate) fn kdrive<'a>(&'a self, drive: i64, jeton: &'a str) -> Kdrive<'a> {
        Kdrive {
            api: self,
            drive,
            jeton,
        }
    }
}

impl Kdrive<'_> {
    async fn appeler(&self, chemin: &str) -> Result<bytes::Bytes, Refus> {
        transport::echanger(
            &self.api.base,
            &self.api.tls,
            Method::GET,
            chemin,
            self.jeton,
            None,
        )
        .await
    }

    pub(crate) async fn lire(&self) -> Result<DriveKdrive, Refus> {
        let corps = self.appeler(&format!("/2/drive/{}", self.drive)).await?;
        donnee(&corps)
    }

    /// Une page du dossier ; sans curseur, la première.
    pub(crate) async fn lister(
        &self,
        dossier: i64,
        curseur: Option<&str>,
    ) -> Result<PageKdrive, Refus> {
        let mut chemin = format!(
            "/3/drive/{}/files/{dossier}/files?limit={PAR_PAGE}",
            self.drive
        );
        if let Some(curseur) = curseur {
            chemin.push_str("&cursor=");
            chemin.extend(utf8_percent_encode(curseur, NON_ALPHANUMERIC));
        }
        let corps = self.appeler(&chemin).await?;
        let liste: Liste = serde_json::from_slice(&corps).map_err(|_| Refus::Indisponible)?;
        Ok(PageKdrive {
            elements: liste.data,
            suite: liste.cursor.filter(|_| liste.has_more),
        })
    }

    pub(crate) async fn element(&self, id: i64) -> Result<ElementKdrive, Refus> {
        let corps = self
            .appeler(&format!("/3/drive/{}/files/{id}", self.drive))
            .await?;
        donnee(&corps)
    }

    /// Télécharge le fichier dans `vers`, qui doit en recevoir exactement `taille` octets.
    pub(crate) async fn telecharger(
        &self,
        id: i64,
        vers: &Path,
        taille: u64,
    ) -> Result<(), transport::Echec> {
        transport::telecharger(
            &self.api.base,
            &self.api.tls,
            &format!("/2/drive/{}/files/{id}/download", self.drive),
            self.jeton,
            (vers, taille),
            self.api.local,
        )
        .await
    }
}
