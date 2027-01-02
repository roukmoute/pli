import { createSignal } from "solid-js";
import type { Repere } from "./vues";

const BOITE = "pli.boite.onglet";
let portee: number | undefined;

function lire(cle: string) {
  try {
    return sessionStorage.getItem(cle);
  } catch {
    return;
  }
}
function ecrire(cle: string, valeur?: string) {
  try {
    if (valeur === undefined) sessionStorage.removeItem(cle);
    else sessionStorage.setItem(cle, valeur);
  } catch {
    /* La navigation fonctionne aussi en mémoire privée. */
  }
}

const RECEPTION = "pli.reception.onglet";
/** Réception d’un onglet à plusieurs boîtes : toutes, ou la seule boîte choisie. */
export type ReceptionOnglet = "toutes" | "filtre";
const [reception, publierReception] = createSignal<ReceptionOnglet>(
  lire(RECEPTION) === "filtre" ? "filtre" : "toutes",
);
/**
 * Une boîte choisie vaut d’une liste à l’autre, Réception comprise, jusqu’au retour
 * explicite à toutes les boîtes.
 */
export const receptionDeLOnglet = reception;
export function choisirReception(valeur: ReceptionOnglet) {
  ecrire(RECEPTION, valeur === "filtre" ? valeur : undefined);
  publierReception(valeur);
}

/** Une requête retardée garde la boîte de son document jusqu’à la navigation. */
export function compteCourant() {
  return portee;
}
export function confirmerBoite(id?: number) {
  portee = id;
  ecrire(BOITE, id?.toString());
}
export function boiteDemandee() {
  const id = Number(
    new URL(location.href).searchParams.get("boite") ?? lire(BOITE),
  );
  return Number.isSafeInteger(id) && id > 0 ? id : undefined;
}
export function lienCompte(url: string, parametre = "compte") {
  return portee ? `${url}?${parametre}=${portee}` : url;
}

const COMMUNE = "pli.reception-commune";
/** Sélection et position de la Réception réunie, laissées avant d’ouvrir une autre boîte. */
export interface RepriseCommune {
  /** Liste réunie qui la reprendra ; sans elle, la Réception. */
  vue?: string;
  choisis: string[];
  haut: number;
}
/** Un fil d’une autre boîte s’ouvre par une nouvelle page : l’onglet garde la reprise. */
export function retenirCommune(reprise: RepriseCommune) {
  ecrire(COMMUNE, JSON.stringify(reprise));
}
/**
 * Rend, une seule fois, la reprise laissée par `retenirCommune`, à la seule liste réunie
 * qui l’a laissée.
 */
export function reprendreCommune(
  vue = "reception",
): RepriseCommune | undefined {
  const valeur = lire(COMMUNE);
  ecrire(COMMUNE);
  try {
    const {
      vue: liste = "reception",
      choisis,
      haut,
    } = JSON.parse(valeur ?? "null") ?? {};
    if (
      liste === vue &&
      Array.isArray(choisis) &&
      choisis.every((id) => typeof id === "string") &&
      Number.isFinite(haut)
    )
      return { choisis, haut };
  } catch {
    /* Une reprise illisible ne rend rien. */
  }
  return undefined;
}

const reperes = new Map<string, string>();
export const RETRAIT = "pli.retrait";
const position = (id: number) => `pli.position.${id}`;
/** Page d’une boîte, et la liste où son retour mène : celle que la boîte retrouvera. */
export interface PageQuittee {
  chemin: string;
  retour?: string;
}
/**
 * Retient la page de la boîte qu’on quitte, par défaut la page affichée. Depuis la page de
 * compte, c’est celle d’où l’avatar l’avait ouverte.
 */
export function memoriserPage(
  id: number,
  page: PageQuittee = {
    chemin: location.pathname,
    retour: history.state?.retour,
  },
) {
  for (const [cle, valeur] of reperes)
    if (cle.startsWith(`${position(id)}.`)) ecrire(cle, valeur);
  ecrire(position(id), JSON.stringify(page));
}
const routeCourrier =
  /^\/(?:reception(?:\/boite)?|flux|justificatifs|favoris|workflows(?:\/\d+)?|repondre-plus-tard|de-cote|nouveaux-expediteurs|historique-du-tri|dossier\/\d+|fil\/[^/?#]+(?:\/message\/[^/?#]+)?|ecrire(?:\/[^/?#]+)?|brouillons)$/;
export function pagePrecedente(id: number): {
  chemin: string;
  retour?: string;
} {
  const page = positionEnregistree(position(id));
  if (typeof page?.chemin === "string" && routeCourrier.test(page.chemin)) {
    const retour = page.retour;
    if (typeof retour === "string" && routeCourrier.test(retour))
      return { chemin: page.chemin, retour };
    return { chemin: page.chemin };
  }
  return { chemin: "/reception" };
}

/** Reconstitue l’entrée précédente de ce fil pour le bouton Retour comme pour le navigateur. */
export function restaurerRetour(id: number) {
  const url = new URL(location.href);
  if (
    url.searchParams.get("boite") !== String(id) ||
    history.state?.pliRetourBoite === id
  )
    return;
  const page = pagePrecedente(id);
  if (page.chemin !== url.pathname || !page.retour) return;
  history.replaceState(null, "", `${page.retour}?boite=${id}`);
  history.pushState({ retour: page.retour, pliRetourBoite: id }, "", url);
}
/** Un lien de courrier garde le compte dans son URL, y compris dans l’historique. */
export function ouvrirDansBoite(compte: number, chemin: string) {
  const separateur = chemin.includes("?") ? "&" : "?";
  location.assign(`${chemin}${separateur}boite=${compte}`);
}
export function allerDansBoite(id: number, reception?: ReceptionOnglet) {
  if (reception) choisirReception(reception);
  const page = pagePrecedente(id);
  ecrire(BOITE, String(id));
  let chemin = page.chemin;
  if (reception === "toutes") chemin = "/reception";
  if (reception === "filtre") chemin = "/reception/boite";
  location.replace(`${chemin}?boite=${id}`);
}
function positionEnregistree(cle: string) {
  const valeur = lire(cle);
  if (valeur) {
    try {
      return JSON.parse(valeur);
    } catch {
      /* La position peut provenir d’une ancienne version. */
    }
  }
}
export function marquerRepere(id: number, vue: string, repere: Repere) {
  const cle = `${position(id)}.${vue}`;
  const valeur = JSON.stringify(repere);
  reperes.set(cle, valeur);
  if (lire(position(id))) ecrire(cle, valeur);
}
export function repereOnglet(id: number, vue: string): Repere | undefined {
  const repere = positionEnregistree(`${position(id)}.${vue}`);
  if (repere && Number.isFinite(repere.defilement)) return repere;
}
export function annoncerRetrait(id: number) {
  try {
    localStorage.setItem(RETRAIT, String(id));
    localStorage.removeItem(RETRAIT);
  } catch {
    /* Appareil privé. */
  }
}
export function effacerPosition(id?: number) {
  // Le compteur de demarrage.js concerne l’onglet entier, même sur un appareil partagé.
  if (id === undefined) ecrire("pli.relances");
  for (const cle of reperes.keys())
    if (id === undefined || cle.startsWith(`${position(id)}.`))
      reperes.delete(cle);
  try {
    for (const cle of Object.keys(sessionStorage)) {
      const toutes = id === undefined;
      if (
        (toutes
          ? cle.startsWith("pli.position.")
          : cle === position(id) || cle.startsWith(`${position(id)}.`)) ||
        (toutes
          ? cle.startsWith("pli.envoi.")
          : cle.startsWith(`pli.envoi.${id}.`)) ||
        (cle.startsWith("pli.redaction.operations.") &&
          (toutes || cle.split(".")[4] === String(id)))
      )
        ecrire(cle);
    }
  } catch {
    /* Le navigateur a déjà fermé le stockage. */
  }
}
