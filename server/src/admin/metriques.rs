//! Point de métriques au format texte de Prometheus. Un compte s’y désigne par son
//! identifiant interne, un dossier par le sien : aucune adresse, aucun objet, aucun nom de
//! dossier.

use std::fmt::Write;

use super::exploitation::Exploitation;
use crate::recherche::Avancement;

struct Texte(String);

impl Texte {
    fn famille(&mut self, nom: &str, aide: &str) {
        let _ = writeln!(self.0, "# HELP {nom} {aide}\n# TYPE {nom} gauge");
    }

    fn valeur(&mut self, nom: &str, etiquettes: &[(&str, String)], valeur: impl std::fmt::Display) {
        let etiquettes = etiquettes
            .iter()
            .map(|(cle, val)| format!("{cle}=\"{val}\""))
            .collect::<Vec<_>>()
            .join(",");
        let _ = if etiquettes.is_empty() {
            writeln!(self.0, "{nom} {valeur}")
        } else {
            writeln!(self.0, "{nom}{{{etiquettes}}} {valeur}")
        };
    }
}

/// Métriques de l’instance à l’heure Unix `maintenant`.
pub(super) fn rendre(
    exploitation: &Exploitation,
    profils_actifs: usize,
    maintenant: i64,
) -> String {
    let mut t = Texte(String::new());
    t.famille("pli_profils_actifs", "Profils serveur actifs.");
    t.valeur("pli_profils_actifs", &[], profils_actifs);
    t.famille("pli_comptes", "Boîtes rattachées au webmail.");
    t.valeur("pli_comptes", &[], exploitation.comptes.len());
    let compte = |id: i64| ("compte", id.to_string());

    t.famille(
        "pli_synchro_age_secondes",
        "Secondes depuis la dernière synchronisation réussie du compte.",
    );
    for c in &exploitation.comptes {
        if let Some(heure) = c.synchro.derniere_reussite {
            t.valeur(
                "pli_synchro_age_secondes",
                &[compte(c.id)],
                (maintenant - heure).max(0),
            );
        }
    }
    t.famille(
        "pli_synchro_en_panne",
        "Synchronisation du compte interrompue, par classe de panne.",
    );
    for c in &exploitation.comptes {
        if let Some(erreur) = &c.synchro.erreur {
            t.valeur(
                "pli_synchro_en_panne",
                &[compte(c.id), ("classe", erreur.classe.nom().into())],
                1,
            );
        }
    }
    t.famille(
        "pli_dossier_verification_age_secondes",
        "Secondes depuis la dernière vérification réussie du dossier.",
    );
    for c in &exploitation.comptes {
        for d in &c.synchro.dossiers {
            if let Some(heure) = d.verifie_le {
                t.valeur(
                    "pli_dossier_verification_age_secondes",
                    &[compte(c.id), ("dossier", d.id.to_string())],
                    (maintenant - heure).max(0),
                );
            }
        }
    }
    for (nom, aide, valeur) in [
        (
            "pli_actions_en_attente",
            "Actions de l’utilisateur pas encore appliquées dans la messagerie.",
            (|c: &super::exploitation::Compte| c.actions_en_attente) as fn(&_) -> i64,
        ),
        (
            "pli_depots_en_attente",
            "Brouillons pas encore déposés dans la messagerie.",
            |c| c.depots_en_attente,
        ),
        ("pli_envois_en_file", "Envois pas encore classés.", |c| {
            c.envois_en_file
        }),
        (
            "pli_entetes_a_importer",
            "En-têtes annoncés par la messagerie et pas encore importés.",
            |c| c.indexation.entetes_a_importer,
        ),
        (
            "pli_textes_non_indexes",
            "Lettres dont le texte n’est pas dans l’index de recherche.",
            |c| c.indexation.textes_non_indexes,
        ),
        (
            "pli_index_reconstruction_en_cours",
            "Reconstruction de l’index de recherche en cours.",
            |c| i64::from(matches!(c.index, Some(Avancement::EnCours { .. }))),
        ),
    ] {
        t.famille(nom, aide);
        for c in &exploitation.comptes {
            t.valeur(nom, &[compte(c.id)], valeur(c));
        }
    }
    t.famille(
        "pli_envois_refuses",
        "Envois refusés par le serveur d’envoi, par classe de refus.",
    );
    for c in &exploitation.comptes {
        for (classe, nombre) in &c.erreurs_smtp {
            t.valeur(
                "pli_envois_refuses",
                &[compte(c.id), ("classe", classe.clone())],
                nombre,
            );
        }
    }
    t.famille(
        "pli_espace_octets",
        "Espace occupé par la base et son journal.",
    );
    t.valeur(
        "pli_espace_octets",
        &[("partie", "base".into())],
        exploitation.espace.base,
    );
    t.valeur(
        "pli_espace_octets",
        &[("partie", "wal".into())],
        exploitation.espace.wal,
    );
    t.famille(
        "pli_espace_compte_octets",
        "Espace occupé par les corps en cache et les fichiers du compte.",
    );
    for c in &exploitation.comptes {
        t.valeur(
            "pli_espace_compte_octets",
            &[compte(c.id), ("partie", "corps".into())],
            c.espace.corps,
        );
        t.valeur(
            "pli_espace_compte_octets",
            &[compte(c.id), ("partie", "fichiers".into())],
            c.espace.fichiers,
        );
    }
    t.0
}
