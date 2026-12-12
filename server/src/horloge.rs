//! Heure Unix des états que le service tient en mémoire.

use std::time::{SystemTime, UNIX_EPOCH};

/// Secondes écoulées depuis l’époque Unix, 0 pour une horloge qui la précéderait.
pub(crate) fn maintenant() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() as i64)
}
