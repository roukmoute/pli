import { createSignal } from "solid-js";
import { langue } from "./index";

/** Fuseau et écriture des heures que le compte a choisis. Sans fuseau, celui de l’appareil. */
export interface Affichage {
  fuseau?: string;
  format: "24h" | "12h";
}

const [affichage, poser] = createSignal<Affichage>({ format: "24h" });

export { affichage };

/** Change le fuseau et l’écriture des heures de toutes les dates affichées. */
export function choisirAffichage(nouveau: Affichage) {
  poser(nouveau);
}

const formateurs = new Map<string, Intl.DateTimeFormat>();

/**
 * Formateur réglé sur la langue, le fuseau et l’écriture des heures choisis. Appelé dans le
 * rendu, il suit leur changement ; chaque combinaison n’est construite qu’une fois.
 */
export function formateur(options: Intl.DateTimeFormatOptions) {
  const avecHeure = Boolean(options.timeStyle || options.hour);
  return () => {
    const { fuseau, format } = affichage();
    const cle = JSON.stringify([
      langue(),
      fuseau,
      avecHeure && format,
      options,
    ]);
    let connu = formateurs.get(cle);
    if (!connu) {
      connu = new Intl.DateTimeFormat(langue(), {
        ...options,
        timeZone: options.timeZone ?? fuseau,
        ...(avecHeure && { hourCycle: format === "12h" ? "h12" : "h23" }),
      });
      formateurs.set(cle, connu);
    }
    return connu;
  };
}
