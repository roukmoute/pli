//! Heure Unix du service.

use std::time::{Duration, UNIX_EPOCH};

/// Une horloge antérieure à l’époque Unix donne une durée nulle.
fn depuis_epoque() -> Duration {
    UNIX_EPOCH.elapsed().unwrap_or_default()
}

pub(crate) fn maintenant() -> i64 {
    depuis_epoque().as_secs() as i64
}

/// Distingue les ouvertures successives dans la même seconde.
pub(crate) fn maintenant_micros() -> i64 {
    depuis_epoque().as_micros() as i64
}

/// Vrai pour un nom de fuseau IANA plausible, comme `Europe/Paris` : 64 caractères au plus,
/// lettres, chiffres et `/_+-`. Le navigateur, qui connaît la base des fuseaux, l’applique.
pub(crate) fn fuseau_lisible(nom: &str) -> bool {
    (1..=64).contains(&nom.len())
        && nom
            .bytes()
            .all(|o| o.is_ascii_alphanumeric() || b"/_+-".contains(&o))
}
