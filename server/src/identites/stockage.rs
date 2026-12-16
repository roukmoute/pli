//! Identités d’envoi et préférences de rédaction de chaque boîte.
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use crate::{Error, db::Database};

/// Signature d’une identité. Le HTML est déjà assaini.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
pub(crate) struct Signature {
    pub texte: String,
    pub html: String,
}

impl Signature {
    /// Bloc ajouté au texte d’un nouveau brouillon, sous la ligne de saisie.
    pub(crate) fn bloc_texte(&self) -> String {
        if self.texte.is_empty() {
            return String::new();
        }
        format!("\n\n-- \n{}", self.texte)
    }

    /// Bloc ajouté au HTML d’un nouveau brouillon, sous le paragraphe de saisie. Une
    /// signature sans HTML reprend son texte, ligne à ligne.
    pub(crate) fn bloc_html(&self) -> String {
        let html = if self.html.is_empty() {
            self.texte
                .replace('&', "&amp;")
                .replace('<', "&lt;")
                .replace('>', "&gt;")
                .replace('\n', "<br>")
        } else {
            self.html.clone()
        };
        if html.is_empty() {
            return String::new();
        }
        format!("<div>-- <br>{html}</div>")
    }
}

/// Identité d’envoi d’une boîte.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Identite {
    pub id: i64,
    pub nom: String,
    pub adresse: String,
    pub signature: Signature,
    pub par_defaut: bool,
}

/// Format dans lequel un nouveau message s’écrit.
#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Format {
    #[default]
    Html,
    Texte,
}

impl Format {
    pub(crate) fn colonne(self) -> &'static str {
        match self {
            Self::Html => "html",
            Self::Texte => "text",
        }
    }

    pub(crate) fn lire(colonne: &str) -> Self {
        if colonne == "text" {
            Self::Texte
        } else {
            Self::Html
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
pub(crate) struct Preferences {
    pub format: Format,
    /// Ctrl ou Cmd + Entrée envoie le message.
    pub raccourci_envoi: bool,
    /// Secondes pendant lesquelles un envoi immédiat peut encore être annulé. Zéro : aucun
    /// délai. Une valeur parmi `DELAIS_ANNULATION`.
    #[serde(default)]
    pub delai_annulation: u8,
}

/// Délai d’annulation d’un compte qui n’a rien réglé : comme chez HEY, une lettre
/// envoyée peut encore être retenue quelques secondes. Un réglage enregistré sans délai
/// le désactive.
pub(crate) const DELAI_PAR_DEFAUT: u8 = 10;

impl Default for Preferences {
    fn default() -> Self {
        Self {
            format: Format::default(),
            raccourci_envoi: false,
            delai_annulation: DELAI_PAR_DEFAUT,
        }
    }
}

/// Délais d’annulation proposés, en secondes.
pub(crate) const DELAIS_ANNULATION: [u8; 5] = [0, 5, 10, 20, 30];

const COLONNES: &str =
    "id,display_name,address,signature_text,signature_html,is_default FROM identities";

fn identite(r: &rusqlite::Row<'_>) -> rusqlite::Result<Identite> {
    Ok(Identite {
        id: r.get(0)?,
        nom: r.get(1)?,
        adresse: r.get(2)?,
        signature: Signature {
            texte: r.get(3)?,
            html: r.get(4)?,
        },
        par_defaut: r.get(5)?,
    })
}

/// Identités de la boîte, celle par défaut d’abord.
pub(crate) fn lister(db: &Connection, compte: i64) -> Result<Vec<Identite>, Error> {
    let mut requete = db.prepare(&format!(
        "SELECT {COLONNES} WHERE account_id=?1 ORDER BY is_default DESC, id"
    ))?;
    let identites = requete
        .query_map([compte], identite)?
        .collect::<Result<_, _>>()?;
    Ok(identites)
}

/// L’identité de la boîte qui porte cette adresse.
pub(crate) fn trouver(
    db: &Connection,
    compte: i64,
    adresse: &str,
) -> Result<Option<Identite>, Error> {
    Ok(db
        .query_row(
            &format!("SELECT {COLONNES} WHERE account_id=?1 AND address=?2"),
            params![compte, adresse],
            identite,
        )
        .optional()?)
}

/// L’identité qui signe les nouveaux messages de la boîte.
pub(crate) fn par_defaut(db: &Connection, compte: i64) -> Result<Option<Identite>, Error> {
    Ok(db
        .query_row(
            &format!("SELECT {COLONNES} WHERE account_id=?1 AND is_default"),
            [compte],
            identite,
        )
        .optional()?)
}

/// Change le nom affiché et la signature. Les brouillons gardent le nom qu’ils ont pris.
pub(crate) fn modifier(
    db: &Database,
    compte: i64,
    id: i64,
    nom: &str,
    signature: &Signature,
) -> Result<Option<Identite>, Error> {
    let writer = db.writer()?;
    let modifiees = writer.execute(
        "UPDATE identities SET display_name=?3,signature_text=?4,signature_html=?5
         WHERE account_id=?1 AND id=?2",
        params![compte, id, nom, signature.texte, signature.html],
    )?;
    if modifiees == 0 {
        return Ok(None);
    }
    Ok(writer
        .query_row(
            &format!("SELECT {COLONNES} WHERE account_id=?1 AND id=?2"),
            params![compte, id],
            identite,
        )
        .optional()?)
}

pub(crate) fn preferences(db: &Connection, compte: i64) -> Result<Preferences, Error> {
    Ok(db
        .query_row(
            "SELECT format,send_shortcut,undo_delay FROM compose_preferences WHERE account_id=?1",
            [compte],
            |r| {
                Ok(Preferences {
                    format: Format::lire(&r.get::<_, String>(0)?),
                    raccourci_envoi: r.get(1)?,
                    delai_annulation: r.get(2)?,
                })
            },
        )
        .optional()?
        .unwrap_or_default())
}

pub(crate) fn regler(db: &Database, compte: i64, preferences: Preferences) -> Result<(), Error> {
    db.writer()?.execute(
        "INSERT INTO compose_preferences(account_id,format,send_shortcut,undo_delay)
         VALUES(?1,?2,?3,?4)
         ON CONFLICT(account_id) DO UPDATE SET format=excluded.format,
             send_shortcut=excluded.send_shortcut,undo_delay=excluded.undo_delay",
        params![
            compte,
            preferences.format.colonne(),
            preferences.raccourci_envoi,
            preferences.delai_annulation
        ],
    )?;
    Ok(())
}
