import { createSignal } from "solid-js";
import { en } from "./en";
import { fr } from "./fr";

export { en, fr };
export type CleLibelle = keyof typeof fr;
export type Dictionnaire = Readonly<Record<CleLibelle, string>>;
export type Langue = "fr" | "en";

export const DICTIONNAIRES: Readonly<Record<Langue, Dictionnaire>> = {
  fr,
  en,
};

// Langue de l’interface. Lu dans le rendu, chaque libellé suit son changement.
const [langue, poser] = createSignal<Langue>("fr");

export { langue };

/** Change la langue des libellés et celle que la page déclare aux lecteurs d’écran. */
export function choisirLangue(nouvelle: Langue) {
  poser(nouvelle);
  if (typeof document !== "undefined") document.documentElement.lang = nouvelle;
}

export function t(
  cle: CleLibelle,
  dictionnaire: Dictionnaire = DICTIONNAIRES[langue()],
): string {
  if (!Object.hasOwn(dictionnaire, cle)) {
    throw new Error(`Libellé inconnu : ${cle}`);
  }
  return dictionnaire[cle];
}
