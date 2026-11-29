import { estPile } from "./piles";
import type { Etat } from "./ressource";
import type { Dossier } from "./vues";

/** Dossier que cette vue affiche. Une vue logique, comme Réception, n’en désigne aucun. */
export function dossierDeVue(catalogue: Etat<Dossier[]>, vue: string) {
  if (catalogue.statut !== "pret") return;
  return catalogue.valeur.find((d) => `dossier/${d.id}` === vue);
}

/** Dossiers où remettre du courrier restauré : ceux qui en reçoivent, hors Corbeille et Indésirables. */
export function dossiersDeRestauration(catalogue: Etat<Dossier[]>) {
  if (catalogue.statut !== "pret") return [];
  return catalogue.valeur.filter(
    (d) => d.selectable && d.role !== "trash" && d.role !== "junk",
  );
}

/** Vrai quand la messagerie de ce compte annonce un dossier d’indésirables. */
export function aDesIndesirables(catalogue: Etat<Dossier[]>) {
  return (
    catalogue.statut === "pret" &&
    catalogue.valeur.some((d) => d.role === "junk")
  );
}

/**
 * Dossiers où ranger du courrier depuis cette vue : ceux qui en reçoivent, sauf
 * celui d’où il part. Une vue logique, comme Réception, part de la boîte de réception.
 * Les Favoris réunissent des lettres de tous les dossiers : aucun n’est écarté.
 */
export function dossiersDeDestination(catalogue: Etat<Dossier[]>, vue: string) {
  if (catalogue.statut !== "pret") return [];
  const depart = (d: Dossier) => {
    if (vue.startsWith("dossier/")) return `dossier/${d.id}` === vue;
    return vue !== "favoris" && !estPile(vue) && d.role === "inbox";
  };
  return catalogue.valeur.filter((d) => d.selectable && !depart(d));
}
