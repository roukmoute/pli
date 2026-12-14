//! Heure Unix des états que le service tient en mémoire.

use std::time::{SystemTime, UNIX_EPOCH};

/// Secondes écoulées depuis l’époque Unix, 0 pour une horloge qui la précéderait.
pub(crate) fn maintenant() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() as i64)
}

/// Vrai pour un nom de fuseau IANA plausible, comme `Europe/Paris` : 64 caractères au plus,
/// lettres, chiffres et `/_+-`. Le navigateur, qui connaît la base des fuseaux, l’applique.
pub(crate) fn fuseau_lisible(nom: &str) -> bool {
    (1..=64).contains(&nom.len())
        && nom
            .bytes()
            .all(|o| o.is_ascii_alphanumeric() || b"/_+-".contains(&o))
}
