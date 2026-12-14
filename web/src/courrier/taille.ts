import { langue, t } from "../i18n";

// Un formateur par langue, construit une seule fois.
const formateurs = new Map<string, Intl.NumberFormat>();

function nombre() {
  const choisie = langue();
  let connu = formateurs.get(choisie);
  if (!connu) {
    connu = new Intl.NumberFormat(choisie, { maximumFractionDigits: 1 });
    formateurs.set(choisie, connu);
  }
  return connu;
}

/** Écrit une taille de fichier : « 512 o », « 1,5 ko », « 25 Mo » ; en anglais, « 1.5 KB ». */
export function ecrireTaille(octets: number) {
  if (octets < 1024) return `${octets} ${t("sizeBytes")}`;
  if (octets < 1024 * 1024)
    return `${nombre().format(octets / 1024)} ${t("sizeKilo")}`;
  return `${nombre().format(octets / (1024 * 1024))} ${t("sizeMega")}`;
}

/** Écrit un nombre exact d’octets : « 1 234 o » ; en anglais, « 1,234 B ». */
export function ecrireOctets(octets: number) {
  return `${nombre().format(octets)} ${t("sizeBytes")}`;
}
