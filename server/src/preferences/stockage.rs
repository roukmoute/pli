//! Réglages de l’instance et préférences des comptes, en base.

use rusqlite::{
    Connection, OptionalExtension, params,
    types::{FromSql, FromSqlError, FromSqlResult, ToSql, ToSqlOutput, ValueRef},
};
use serde::{Deserialize, Serialize};

use crate::{Error, db::Database};

/// Les valeurs d’un réglage, écrites de même en JSON et en base.
macro_rules! valeurs {
    ($(#[$doc:meta])* $nom:ident { $($variante:ident => $texte:literal),+ $(,)? }) => {
        $(#[$doc])*
        #[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
        pub(crate) enum $nom {
            $(#[serde(rename = $texte)] $variante),+
        }

        impl ToSql for $nom {
            fn to_sql(&self) -> rusqlite::Result<ToSqlOutput<'_>> {
                Ok(match self { $(Self::$variante => $texte),+ }.into())
            }
        }

        impl FromSql for $nom {
            fn column_result(valeur: ValueRef<'_>) -> FromSqlResult<Self> {
                match valeur.as_str()? {
                    $($texte => Ok(Self::$variante),)+
                    _ => Err(FromSqlError::InvalidType),
                }
            }
        }
    };
}

valeurs!(
    /// Thème de l’interface. « Système » suit le réglage clair ou sombre de l’appareil.
    Theme { Clair => "clair", Sombre => "sombre", Systeme => "systeme" }
);
valeurs!(
    /// Langue de l’interface.
    Langue { Fr => "fr", En => "en" }
);
valeurs!(
    /// Écriture des heures : sur 24 heures, ou sur 12 avec AM et PM.
    FormatHoraire { H24 => "24h", H12 => "12h" }
);
valeurs!(
    /// Largeur de la colonne de lecture.
    Largeur { Normale => "normale", Large => "large" }
);
valeurs!(
    /// Hauteur des lignes des listes.
    Densite { Confortable => "confortable", Compacte => "compacte" }
);

/// Bornes du nombre de lignes d’une page, celles des requêtes de liste.
pub(crate) const LIGNES: std::ops::RangeInclusive<u8> = 1..=100;

/// Un réglage de l’instance, et si chaque compte peut le changer.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
pub(crate) struct Reglage<T> {
    pub valeur: T,
    pub modifiable: bool,
}

/// Réglages que l’administration pose pour toute l’instance.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
pub(crate) struct Globaux {
    pub theme: Reglage<Theme>,
    pub langue: Reglage<Langue>,
    pub format_horaire: Reglage<FormatHoraire>,
    pub largeur_lecture: Reglage<Largeur>,
    pub densite: Reglage<Densite>,
    /// Sans valeur, chaque liste garde la taille de page du serveur.
    pub lignes_par_page: Reglage<Option<u8>>,
}

/// Préférences d’un compte, communes à ses appareils. Absente, une valeur suit l’instance.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct DuCompte {
    #[serde(default)]
    pub langue: Option<Langue>,
    /// Nom IANA, comme `Europe/Paris`. Absent : le fuseau de l’appareil.
    #[serde(default)]
    pub fuseau: Option<String>,
    #[serde(default)]
    pub format_horaire: Option<FormatHoraire>,
    #[serde(default)]
    pub lignes_par_page: Option<u8>,
    #[serde(default)]
    pub lu_a_l_ouverture: Option<bool>,
    #[serde(default)]
    pub lecture_en_serie: Option<bool>,
}

pub(crate) fn globaux(db: &Connection) -> Result<Globaux, Error> {
    Ok(db.query_row(
        "SELECT theme,theme_free,language,language_free,time_format,time_format_free,
                reading_width,reading_width_free,density,density_free,page_size,page_size_free
         FROM global_preferences",
        [],
        |r| {
            Ok(Globaux {
                theme: Reglage {
                    valeur: r.get(0)?,
                    modifiable: r.get(1)?,
                },
                langue: Reglage {
                    valeur: r.get(2)?,
                    modifiable: r.get(3)?,
                },
                format_horaire: Reglage {
                    valeur: r.get(4)?,
                    modifiable: r.get(5)?,
                },
                largeur_lecture: Reglage {
                    valeur: r.get(6)?,
                    modifiable: r.get(7)?,
                },
                densite: Reglage {
                    valeur: r.get(8)?,
                    modifiable: r.get(9)?,
                },
                lignes_par_page: Reglage {
                    valeur: r.get(10)?,
                    modifiable: r.get(11)?,
                },
            })
        },
    )?)
}

pub(crate) fn regler_globaux(db: &Database, g: &Globaux) -> Result<(), Error> {
    db.writer()?.execute(
        "UPDATE global_preferences SET theme=?1,theme_free=?2,language=?3,language_free=?4,
             time_format=?5,time_format_free=?6,reading_width=?7,reading_width_free=?8,
             density=?9,density_free=?10,page_size=?11,page_size_free=?12",
        params![
            g.theme.valeur,
            g.theme.modifiable,
            g.langue.valeur,
            g.langue.modifiable,
            g.format_horaire.valeur,
            g.format_horaire.modifiable,
            g.largeur_lecture.valeur,
            g.largeur_lecture.modifiable,
            g.densite.valeur,
            g.densite.modifiable,
            g.lignes_par_page.valeur,
            g.lignes_par_page.modifiable,
        ],
    )?;
    Ok(())
}

pub(crate) fn du_compte(db: &Connection, compte: i64) -> Result<DuCompte, Error> {
    Ok(db
        .query_row(
            "SELECT language,time_zone,time_format,page_size,mark_read_on_open,serial_reading
             FROM account_preferences WHERE account_id=?1",
            [compte],
            |r| {
                Ok(DuCompte {
                    langue: r.get(0)?,
                    fuseau: r.get(1)?,
                    format_horaire: r.get(2)?,
                    lignes_par_page: r.get(3)?,
                    lu_a_l_ouverture: r.get(4)?,
                    lecture_en_serie: r.get(5)?,
                })
            },
        )
        .optional()?
        .unwrap_or_default())
}

pub(crate) fn regler_compte(db: &Database, compte: i64, p: &DuCompte) -> Result<(), Error> {
    db.writer()?.execute(
        "INSERT INTO account_preferences(account_id,language,time_zone,time_format,page_size,
             mark_read_on_open,serial_reading)
         VALUES(?1,?2,?3,?4,?5,?6,?7)
         ON CONFLICT(account_id) DO UPDATE SET language=excluded.language,
             time_zone=excluded.time_zone,time_format=excluded.time_format,
             page_size=excluded.page_size,mark_read_on_open=excluded.mark_read_on_open,
             serial_reading=excluded.serial_reading",
        params![
            compte,
            p.langue,
            p.fuseau,
            p.format_horaire,
            p.lignes_par_page,
            p.lu_a_l_ouverture,
            p.lecture_en_serie,
        ],
    )?;
    Ok(())
}

/// Taille de la première page d’une liste : celle du compte s’il peut la choisir, sinon
/// celle de l’instance. Sans l’une ni l’autre, la taille de configuration du serveur.
pub(crate) fn lignes_par_page(
    db: &Connection,
    compte: Option<i64>,
) -> Result<Option<usize>, Error> {
    let instance = globaux(db)?.lignes_par_page;
    let propre = match compte {
        Some(compte) if instance.modifiable => du_compte(db, compte)?.lignes_par_page,
        _ => None,
    };
    Ok(propre.or(instance.valeur).map(usize::from))
}
