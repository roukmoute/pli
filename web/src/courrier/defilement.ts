import { createEffect, onSettled } from "solid-js";
import type { VueCourrier } from "../sync";
import {
  type Appui,
  memoriserAncre,
  releverAppuis,
  restaurerPosition,
  retablirAppui,
  viserDebut,
} from "./position";

// Distance au bas de la liste, en pixels, sous laquelle la page suivante est demandée.
export const APPROCHE = 600;

function reprendrePointDeLecture(entree: VueCourrier, zone: () => HTMLElement) {
  // Sur un appareil sans cache courrier, retrouver l’ancre dans les pages déjà lues.
  let retour = entree.retourBoite;
  let dernierCurseur: string | null = null;
  createEffect(entree.etat, (etat) => {
    if (!retour || etat.statut !== "pret") return;
    const { nouveaux, deja_vus, curseur_suivant } = etat.valeur;
    const cible = retour.ancre?.fil || retour.fil;
    const lignes = [...nouveaux, ...deja_vus];
    if (
      cible &&
      !lignes.some((ligne) => ligne.id === cible) &&
      curseur_suivant &&
      retour.lignes_chargees &&
      lignes.length < retour.lignes_chargees &&
      dernierCurseur !== curseur_suivant
    ) {
      dernierCurseur = curseur_suivant;
      void entree.suite.charger();
      return;
    }
    const cadre = zone();
    const repere = retour;
    retour = undefined;
    queueMicrotask(() => {
      if (cadre.isConnected) restaurerPosition(cadre, repere);
    });
  });
}

// Garde la place de lecture d’une liste : ancre mémorisée par vue, ligne sous
// le pointeur immobile quand la liste change, suite demandée près du bas.
// `actualisee` indique que l’actualisation de montage est partie : la liste en
// cache se peint avant toute requête, page suivante comprise.
export function suivreDefilement(
  entree: VueCourrier,
  zone: () => HTMLElement,
  actualisee: () => boolean,
) {
  let image: number | undefined;
  let pointeur: { x: number; y: number } | undefined;

  function constater() {
    const cadre = zone();
    // En haut de liste, le courrier arrivé est sous les yeux.
    if (!cadre.scrollTop) entree.arrivees.voir();
    const reste = cadre.scrollHeight - cadre.scrollTop - cadre.clientHeight;
    if (actualisee() && reste < APPROCHE && !entree.suite.echec())
      void entree.suite.charger();
  }

  function mesurer() {
    entree.repere.defilement = zone().scrollTop;
    if (image !== undefined) return;
    image = requestAnimationFrame(() => {
      image = undefined;
      memoriserAncre(zone(), entree.repere);
      entree.sauverRepere();
      constater();
    });
  }

  reprendrePointDeLecture(entree, zone);

  function ancre() {
    return entree.repere.ancre ? [entree.repere.ancre] : [];
  }

  // Un changement de largeur ou de hauteur garde la première ligne visible.
  function ajuster() {
    retablirAppui(zone(), ancre());
    mesurer();
  }

  createEffect(
    (): Appui[] => {
      entree.etat();
      // Le calcul précède l’écriture du DOM : la mesure décrit l’ancienne liste.
      const cadre = zone();
      if (!cadre) return [];
      const pointe = pointeur
        ? document.elementFromPoint?.(pointeur.x, pointeur.y)
        : undefined;
      return releverAppuis(cadre, pointe);
    },
    (appuis) => {
      const cadre = zone();
      retablirAppui(cadre, appuis);
      entree.repere.defilement = cadre.scrollTop;
      memoriserAncre(cadre, entree.repere);
      constater();
    },
    { defer: true },
  );

  onSettled(() => {
    const cadre = zone();
    restaurerPosition(cadre, entree.repere);
    // Après le retour d’un fil, l’ancre désigne la ligne réellement affichée.
    memoriserAncre(cadre, entree.repere);
    constater();
    window.addEventListener("pagehide", entree.sauverRepere);
    window.addEventListener("resize", ajuster);
    const tailles =
      typeof ResizeObserver === "function"
        ? new ResizeObserver(ajuster)
        : undefined;
    for (const contenu of cadre.children) tailles?.observe(contenu);
    return () => {
      window.removeEventListener("pagehide", entree.sauverRepere);
      entree.sauverRepere();
      window.removeEventListener("resize", ajuster);
      tailles?.disconnect();
      if (image !== undefined) cancelAnimationFrame(image);
    };
  });

  return {
    mesurer,
    pointer(e: PointerEvent) {
      pointeur = { x: e.clientX, y: e.clientY };
    },
    quitter() {
      pointeur = undefined;
    },
    debut() {
      viserDebut(zone());
      entree.arrivees.voir();
    },
  };
}
