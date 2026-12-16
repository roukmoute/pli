import type { Selection } from "../sync/selection";
import { type Clavier, clavier } from "./raccourcis";

// Une ligne s’étend à son élément de liste : la case et l’étoile en font partie.
function contient(ligne: HTMLElement, actif: Element | null) {
  return (ligne.closest("li") ?? ligne).contains(actif);
}

/**
 * Ligne voisine de celle qui contient le focus, dans l’ordre du document. Sans
 * ligne au focus, la première ouvre le parcours.
 */
export function voisine(
  lignes: readonly HTMLElement[],
  actif: Element | null,
  pas: 1 | -1,
): HTMLElement | undefined {
  const rang = lignes.findIndex((ligne) => contient(ligne, actif));
  return rang < 0 ? lignes[0] : lignes[rang + pas];
}

/**
 * Maj et les flèches, ou J et K, étendent la sélection depuis la ligne au focus, qui
 * passe à sa voisine ; Ctrl ou Cmd+A coche toutes les lignes et Échap vide la sélection.
 */
function lierSelection(
  lignes: () => HTMLElement[],
  cible: Clavier,
  selection: Selection,
) {
  const ordre = () => lignes().map((ligne) => ligne.dataset.fil ?? "");
  const etendre = (pas: 1 | -1) => {
    const actuelle = lignes().find((l) => contient(l, document.activeElement));
    const suivante = voisine(lignes(), document.activeElement, pas);
    if (!actuelle || !suivante) return;
    selection.etendre(
      ordre(),
      suivante.dataset.fil ?? "",
      actuelle.dataset.fil,
    );
    suivante.focus();
  };
  return [
    cible.lier("etendreSuivant", () => etendre(1)),
    cible.lier("etendrePrecedent", () => etendre(-1)),
    cible.lier("toutSelectionner", () => selection.cocher(ordre(), true)),
    cible.lier("deselectionner", () => selection.aucun()),
  ];
}

/**
 * J, K et les flèches parcourent les lignes d’une zone ; X coche la ligne au
 * focus, comme un clic sur sa case. Avec une sélection, les raccourcis de
 * `lierSelection` s’y ajoutent. Rend de quoi retirer ces raccourcis.
 */
export function lierLignes(
  zone: () => ParentNode | undefined,
  selecteur = "[data-fil]",
  cible: Clavier = clavier,
  selection?: Selection,
) {
  const lignes = () =>
    Array.from(zone()?.querySelectorAll<HTMLElement>(selecteur) ?? []);
  const aller = (pas: 1 | -1) =>
    voisine(lignes(), document.activeElement, pas)?.focus();
  const retraits = [
    ...(selection ? lierSelection(lignes, cible, selection) : []),
    cible.lier("suivant", () => aller(1)),
    cible.lier("precedent", () => aller(-1)),
    cible.lier("selectionner", () => {
      const ligne = lignes().find((l) => contient(l, document.activeElement));
      ligne
        ?.closest("li")
        ?.querySelector<HTMLInputElement>("input[type=checkbox]")
        ?.click();
    }),
  ];
  return () => {
    for (const retirer of retraits) retirer();
  };
}
