//! Dernières lignes du journal, gardées en mémoire pour l’administration. Une adresse y
//! perd sa partie locale : le journal ne garde ni adresse complète ni contenu de courrier.

use std::{
    collections::VecDeque,
    io,
    sync::{Mutex, OnceLock},
};

use tracing_subscriber::fmt::MakeWriter;

/// Lignes gardées : les plus anciennes laissent la place aux nouvelles.
const CAPACITE: usize = 500;

static LIGNES: OnceLock<Mutex<VecDeque<String>>> = OnceLock::new();

fn lignes() -> &'static Mutex<VecDeque<String>> {
    LIGNES.get_or_init(|| Mutex::new(VecDeque::with_capacity(CAPACITE)))
}

/// Remplace la partie locale de chaque adresse par « … » : `alice@recette.test` devient
/// `…@recette.test`.
pub(crate) fn masquer_adresses(texte: &str) -> String {
    let mut sortie = String::with_capacity(texte.len());
    for (rang, morceau) in texte.split('@').enumerate() {
        if rang == 0 {
            sortie.push_str(morceau);
            continue;
        }
        // La partie locale est la fin du morceau précédent, jusqu’au dernier séparateur.
        let debut = sortie
            .char_indices()
            .rev()
            .find(|&(_, c)| !(c.is_alphanumeric() || "._%+-".contains(c)))
            .map_or(0, |(i, c)| i + c.len_utf8());
        if debut < sortie.len() {
            sortie.truncate(debut);
            sortie.push('…');
        }
        sortie.push('@');
        sortie.push_str(morceau);
    }
    sortie
}

/// Garde une ligne, adresse masquée.
pub(crate) fn garder(ligne: &str) {
    let ligne = masquer_adresses(ligne.trim_end());
    if ligne.is_empty() {
        return;
    }
    if let Ok(mut lignes) = lignes().lock() {
        if lignes.len() == CAPACITE {
            lignes.pop_front();
        }
        lignes.push_back(ligne);
    }
}

/// Les lignes gardées, de la plus ancienne à la plus récente.
pub(crate) fn lire() -> Vec<String> {
    lignes()
        .lock()
        .map(|lignes| lignes.iter().cloned().collect())
        .unwrap_or_default()
}

/// Couche qui écrit dans `sortie` le journal relu par l’administration, sans couleurs : ses
/// lignes s’y affichent telles quelles.
pub(crate) fn couche<S, W>(sortie: W) -> impl tracing_subscriber::Layer<S>
where
    S: tracing::Subscriber + for<'a> tracing_subscriber::registry::LookupSpan<'a>,
    W: for<'a> MakeWriter<'a> + 'static,
{
    tracing_subscriber::fmt::layer()
        .with_ansi(false)
        .with_writer(sortie)
}

/// Destination du journal qui garde chaque évènement dans les lignes en mémoire.
#[derive(Clone, Copy, Default)]
pub struct Tampon;

pub struct LigneEnCours(Vec<u8>);

impl io::Write for LigneEnCours {
    fn write(&mut self, octets: &[u8]) -> io::Result<usize> {
        self.0.extend_from_slice(octets);
        Ok(octets.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

impl Drop for LigneEnCours {
    fn drop(&mut self) {
        for ligne in String::from_utf8_lossy(&self.0).lines() {
            garder(ligne);
        }
    }
}

impl<'a> MakeWriter<'a> for Tampon {
    type Writer = LigneEnCours;

    fn make_writer(&'a self) -> Self::Writer {
        LigneEnCours(Vec::new())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn masque_chaque_adresse_et_garde_le_reste() {
        assert_eq!(
            masquer_adresses(
                "account_id=3 vers alice.martin+test@recette.test, <bob@exemple.test> et é@x.test"
            ),
            "account_id=3 vers …@recette.test, <…@exemple.test> et …@x.test"
        );
        // Une adresse en tête de texte perd aussi toute sa partie locale.
        assert_eq!(
            masquer_adresses("alice@recette.test écrit"),
            "…@recette.test écrit"
        );
        assert_eq!(masquer_adresses("@seul et rien"), "@seul et rien");
        assert_eq!(masquer_adresses("sans arobase"), "sans arobase");
    }

    /// Copie partagée de ce qu’écrit une couche, pour la relire dans un test.
    #[derive(Clone, Default)]
    struct Copie(std::sync::Arc<Mutex<Vec<u8>>>);

    impl io::Write for Copie {
        fn write(&mut self, octets: &[u8]) -> io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(octets);
            Ok(octets.len())
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn la_couche_du_journal_ecrit_sans_couleurs() {
        use tracing_subscriber::layer::SubscriberExt;
        let copie = Copie::default();
        let sortie = copie.clone();
        let abonne = tracing_subscriber::registry().with(couche(move || sortie.clone()));
        tracing::subscriber::with_default(abonne, || tracing::info!("une ligne à relire"));
        let texte = String::from_utf8(copie.0.lock().unwrap().clone()).unwrap();
        assert!(texte.contains("une ligne à relire"), "{texte:?}");
        assert!(!texte.contains('\u{1b}'), "{texte:?}");
    }

    #[test]
    fn garde_les_dernieres_lignes_dans_la_limite() {
        let avant = lire().len();
        garder("  ");
        assert_eq!(lire().len(), avant);
        for rang in 0..CAPACITE + 2 {
            garder(&format!("ligne {rang} de zoe@recette.test\n"));
        }
        let lignes = lire();
        assert_eq!(lignes.len(), CAPACITE);
        assert_eq!(
            lignes.last().map(String::as_str),
            Some(format!("ligne {} de …@recette.test", CAPACITE + 1).as_str())
        );
        // Une ligne écrite par la couche de journal rejoint aussi le tampon.
        {
            use std::io::Write;
            let mut ligne = Tampon.make_writer();
            ligne.write_all(b"INFO depuis ann@recette.test\n").unwrap();
            ligne.flush().unwrap();
        }
        assert_eq!(
            lire().last().map(String::as_str),
            Some("INFO depuis …@recette.test")
        );
    }
}
