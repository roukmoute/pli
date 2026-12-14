import type { Etat, Preferences } from "../src/sync/preferences";

/** Préférence que le compte peut changer, héritée par défaut. */
export const libre = <T>(valeur: T, herite = true): Etat<T> => ({
  valeur,
  herite,
  modifiable: true,
});

/** Réglage que l’administration a fixé pour toute l’instance. */
export const fixe = <T>(valeur: T): Etat<T> => ({
  valeur,
  herite: true,
  modifiable: false,
});

/** Préférences par défaut d’un compte, à compléter pour chaque test. */
export function preferencesDeTest(
  partiel: Partial<Preferences> = {},
): Preferences {
  return {
    langue: libre("fr" as const),
    fuseau: libre<string | null>(null),
    format_horaire: libre("24h" as const),
    lignes_par_page: libre(30),
    lu_a_l_ouverture: libre(true),
    lecture_en_serie: libre(false),
    theme: libre("clair" as const),
    largeur_lecture: libre("normale" as const),
    densite: libre("confortable" as const),
    ...partiel,
  };
}
