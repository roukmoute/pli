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

// Dernière langue de l’appareil : la page de connexion la reprend avant toute session.
const LANGUE = "pli.langue";

export function langueDeLAppareil(
  stockage: Storage | undefined = globalThis.localStorage,
): Langue {
  return stockage?.getItem(LANGUE) === "en" ? "en" : "fr";
}

export function memoriserLangue(
  langue: Langue,
  stockage: Storage = localStorage,
) {
  stockage.setItem(LANGUE, langue);
}

// Langue de l’interface, d’abord celle de l’appareil. Lu dans le rendu, chaque libellé
// suit son changement.
const [langue, poser] = createSignal<Langue>(langueDeLAppareil());
// La page porte la langue de ses libellés dès le chargement.
if (typeof document !== "undefined") document.documentElement.lang = langue();

export { langue };

/** Change la langue des libellés et celle que la page déclare aux lecteurs d’écran. */
export function choisirLangue(nouvelle: Langue) {
  poser(nouvelle);
  if (typeof document !== "undefined") document.documentElement.lang = nouvelle;
}

/** Oublie la langue retenue par l’appareil : l’interface reprend sa langue par défaut. */
export function oublierLangue(stockage: Storage = localStorage) {
  stockage.removeItem(LANGUE);
  choisirLangue(langueDeLAppareil(stockage));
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
