//! Recherche en ligne : dans les dossiers du périmètre, la messagerie cherche parmi les
//! lettres dont l’index n’a pas encore le texte. Les lettres qu’elle trouve rejoignent les
//! résultats de l’index, sans doublon, après les mêmes filtres.

use std::sync::Arc;

use mail_parser::DateTime;

use super::{DATES, Demande, stockage};
use crate::{
    Error,
    db::Database,
    sync::{DossierEnLigne, Jeton, Lecteur},
};

const JOUR: i64 = 86_400;
const MOIS: [&str; 12] = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

/// Lettres trouvées en ligne ([dossier, génération, UID]) et l’issue de la recherche.
pub(super) struct EnLigne {
    pub lettres: Vec<(i64, u32, u32)>,
    pub etat: &'static str,
}

/// Une messagerie injoignable laisse les résultats de l’index seuls, et le dit.
pub(super) async fn chercher(
    db: &Arc<Database>,
    lecteur: &Lecteur,
    demande: &Arc<Demande>,
    version: u32,
) -> EnLigne {
    match parcourir(db, lecteur, demande, version).await {
        Ok(lettres) => EnLigne {
            lettres,
            etat: "complete",
        },
        Err(_) => EnLigne {
            lettres: Vec::new(),
            etat: "indisponible",
        },
    }
}

async fn parcourir(
    db: &Arc<Database>,
    lecteur: &Lecteur,
    demande: &Arc<Demande>,
    version: u32,
) -> Result<Vec<(i64, u32, u32)>, Error> {
    let (base, lue) = (db.clone(), demande.clone());
    let dossiers = tokio::task::spawn_blocking(move || -> Result<_, Error> {
        Ok(stockage::dossiers_en_ligne(
            &*base.reader()?,
            &lue,
            version,
        )?)
    })
    .await??;
    if dossiers.is_empty() {
        return Ok(Vec::new());
    }
    let chemins = dossiers
        .iter()
        .map(|(_, chemin, generation)| DossierEnLigne {
            chemin: chemin.clone(),
            generation: *generation,
        })
        .collect::<Vec<_>>();
    let trouves = lecteur
        .chercher(demande.compte, &chemins, &criteres(demande))
        .await?;
    Ok(dossiers
        .iter()
        .zip(trouves)
        .flat_map(|(&(dossier, _, generation), uids)| {
            uids.into_iter().map(move |uid| (dossier, generation, uid))
        })
        .collect())
}

/// Mots d’une saisie, sans caractère de contrôle. Comme pour l’index, un mot sans lettre ni
/// chiffre ne compte pas.
fn mots(saisie: Option<&str>) -> Vec<String> {
    saisie
        .unwrap_or_default()
        .split_whitespace()
        .filter(|mot| mot.chars().any(char::is_alphanumeric))
        .map(|mot| mot.chars().filter(|c| !c.is_control()).collect())
        .collect()
}

fn mot(texte: &str) -> Jeton {
    Jeton::Mot(texte.to_owned())
}

/// Date IMAP (jour-mois-année) de ce moment, en temps universel.
fn jour(secondes: i64) -> String {
    let date = DateTime::from_timestamp(secondes.clamp(*DATES.start(), *DATES.end()));
    format!(
        "{}-{}-{}",
        date.day,
        MOIS[usize::from(date.month) - 1],
        date.year
    )
}

/// Critères IMAP d’une recherche : chaque mot doit se trouver, comme dans l’index. Un nom
/// de pièce se cherche dans le corps, où se trouvent les en-têtes des pièces. Les dates
/// s’élargissent d’un jour de chaque côté, car la messagerie compte en jours ; le filtre
/// exact se refait sur les lettres trouvées, comme celui des pièces.
fn criteres(demande: &Demande) -> Vec<Jeton> {
    let filtres = &demande.identite.filtres;
    let simples = [
        ("TEXT", Some(demande.identite.requete.as_str())),
        ("TEXT", filtres.aussi.as_deref()),
        ("FROM", filtres.expediteur.as_deref()),
        ("SUBJECT", filtres.objet.as_deref()),
        ("BODY", filtres.texte.as_deref()),
        ("BODY", filtres.piece.as_deref()),
    ];
    let mut jetons = Vec::new();
    for (cle, saisie) in simples {
        for valeur in mots(saisie) {
            jetons.extend([mot(cle), Jeton::Valeur(valeur)]);
        }
    }
    if let Some(expression) = &filtres.expression {
        let phrase = expression.split_whitespace().collect::<Vec<_>>().join(" ");
        let valeur = phrase.chars().filter(|c| !c.is_control()).collect();
        jetons.extend([mot("TEXT"), Jeton::Valeur(valeur)]);
    }
    for valeur in mots(filtres.sans.as_deref()) {
        jetons.extend([mot("NOT"), mot("TEXT"), Jeton::Valeur(valeur)]);
    }
    for valeur in mots(filtres.destinataire.as_deref()) {
        jetons.extend([mot("OR"), mot("TO"), Jeton::Valeur(valeur.clone())]);
        jetons.extend([mot("OR"), mot("CC"), Jeton::Valeur(valeur.clone())]);
        jetons.extend([mot("BCC"), Jeton::Valeur(valeur)]);
    }
    if let Some(depuis) = filtres.depuis {
        jetons.extend([mot("SINCE"), mot(&jour(depuis - JOUR))]);
    }
    if let Some(avant) = filtres.avant {
        jetons.extend([mot("BEFORE"), mot(&jour(avant + JOUR))]);
    }
    jetons
}

#[cfg(test)]
mod tests {
    use super::{Demande, criteres, jour};
    use crate::{
        recherche::{Filtres, Identite, Perimetre},
        sync::Jeton,
    };

    fn lire(jetons: &[Jeton]) -> String {
        jetons
            .iter()
            .map(|jeton| match jeton {
                Jeton::Mot(mot) => mot.clone(),
                Jeton::Valeur(valeur) => format!("«{valeur}»"),
            })
            .collect::<Vec<_>>()
            .join(" ")
    }

    fn demande(requete: &str, filtres: Filtres) -> Demande {
        Demande {
            compte: 1,
            identite: Identite {
                requete: requete.into(),
                perimetre: "tout".into(),
                sous_dossiers: false,
                tri: false,
                filtres,
                en_ligne: true,
            },
            expression: String::new(),
            perimetre: Perimetre {
                cle: "tout".into(),
                dossier: None,
                mode: Some("tout"),
            },
            taille: 30,
            apres: None,
        }
    }

    #[test]
    fn chaque_champ_devient_son_critere_imap() {
        let filtres = Filtres {
            aussi: Some("été".into()),
            expression: Some("dossier  de\tmars\u{7}".into()),
            sans: Some("brouillon devis".into()),
            expediteur: Some("Noa !!".into()),
            destinataire: Some("léa".into()),
            objet: Some("devis".into()),
            texte: Some("tondeuse".into()),
            piece: Some("plan.pdf".into()),
            pieces: true,
            depuis: Some(86_400 * 3 + 5),
            avant: Some(86_400 * 40),
        };
        assert_eq!(
            lire(&criteres(&demande("été\u{7}  x", filtres))),
            concat!(
                "TEXT «été» TEXT «x» TEXT «été» FROM «Noa» SUBJECT «devis» BODY «tondeuse» ",
                "BODY «plan.pdf» TEXT «dossier de mars» NOT TEXT «brouillon» NOT TEXT «devis» OR TO «léa» OR CC «léa» BCC «léa» ",
                "SINCE 3-Jan-1970 BEFORE 11-Feb-1970"
            )
        );
        assert_eq!(
            lire(&criteres(&demande("facture", Filtres::default()))),
            "TEXT «facture»"
        );
    }

    #[test]
    fn une_date_hors_des_bornes_reste_dans_le_calendrier_imap() {
        assert_eq!(jour(-5), "1-Jan-1970");
        assert_eq!(jour(86_400 * 59), "1-Mar-1970");
        assert_eq!(jour(253_402_300_799 + 86_400), "31-Dec-9999");
    }
}
