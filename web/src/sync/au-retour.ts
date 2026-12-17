/** Page dont on suit la visibilité ; un faux document suffit aux tests. */
export interface PageVisible {
  readonly visibilityState: DocumentVisibilityState;
  addEventListener(type: "visibilitychange", ecouteur: () => void): void;
  removeEventListener(type: "visibilitychange", ecouteur: () => void): void;
}

/**
 * Relit une donnée secondaire quand l’onglet redevient visible, au plus une fois par
 * `delai` millisecondes. Lue une fois par boîte, elle ne se redemande pas à chaque retour
 * d’un fil à la liste.
 */
export function relireAuRetour(
  relire: () => void,
  delai = 60_000,
  page: PageVisible = document,
  maintenant: () => number = Date.now,
) {
  let derniere = maintenant();
  const revenir = () => {
    if (page.visibilityState !== "visible") return;
    if (maintenant() - derniere < delai) return;
    derniere = maintenant();
    relire();
  };
  page.addEventListener("visibilitychange", revenir);
  return () => page.removeEventListener("visibilitychange", revenir);
}

/**
 * Lecture d’une donnée secondaire : faite au premier affichage, puis seulement quand on la
 * relit. Un affichage suivant, comme le retour d’un fil à la liste, s’en passe.
 */
export function lectureUnique(lire: () => Promise<void>) {
  let lue = false;
  return {
    assurer() {
      if (lue) return;
      lue = true;
      void lire();
    },
    /** Relit une donnée déjà lue ; jamais affichée, elle attend son premier affichage. */
    relire() {
      if (lue) void lire();
    },
  };
}
