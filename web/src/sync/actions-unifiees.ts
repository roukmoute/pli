import { request } from "./api";
import { appliquerIndicateur } from "./indicateurs";
import {
  creerOperations,
  type Operations,
  type TypeOperation,
} from "./operations";
import type { BoiteReception, FilRecu, PageCommune } from "./reception-unifiee";
import { creerSelection } from "./selection";
import type { Fil } from "./vues";

export function requeteDe(compte: number): typeof request {
  return (chemin, methode, corps, signal) =>
    request(chemin, methode, corps, signal, compte);
}
const cle = (compte: number, fil: string) => `${compte}:${fil}`;
export function grouper(ids: string[]) {
  const groupes = new Map<number, string[]>();
  for (const id of ids) {
    const separateur = id.indexOf(":");
    const compte = Number(id.slice(0, separateur));
    const cibles = groupes.get(compte) ?? [];
    cibles.push(id.slice(separateur + 1));
    groupes.set(compte, cibles);
  }
  return groupes;
}

export function actionsUnifiees(
  actualiser: () => Promise<void>,
  boites: () => BoiteReception[],
  requete = requeteDe,
) {
  const operations = new Map<number, Operations>();
  function file(compte: number) {
    let result = operations.get(compte);
    if (!result) {
      result = creerOperations(
        actualiser,
        undefined,
        undefined,
        requete(compte),
      );
      operations.set(compte, result);
    }
    return result;
  }
  async function lancer(type: TypeOperation, ids: string[]) {
    const lot = [...grouper(ids)].map(async ([compte, cibles]) => {
      const permise = boites().some((b) => b.id === compte);
      const refusees = permise
        ? await file(compte).lancer({ type, vue: "reception", cibles })
        : cibles;
      return refusees.map((id) => cle(compte, id));
    });
    return (await Promise.all(lot)).flat();
  }
  function projeter(source: FilRecu, adresse: string) {
    let fil: Fil = source;
    for (const attente of file(source.compte).enAttente()) {
      if (!attente.cibles.includes(source.id)) continue;
      if (attente.type === "archiver" || attente.type === "corbeille") return;
      fil = appliquerIndicateur(fil, attente.type, true);
    }
    return {
      ...fil,
      adresse,
      compte: source.compte,
      original: source.id,
      id: cle(source.compte, source.id),
    };
  }
  function lignes(pages: PageCommune[]) {
    const adresses = new Map(boites().map((b) => [b.id, b.adresse]));
    const uniques = new Map<string, NonNullable<ReturnType<typeof projeter>>>();
    for (const p of pages) {
      for (const brut of [...p.nouveaux, ...p.deja_vus]) {
        const adresse = adresses.get(brut.compte);
        if (!adresse) continue;
        const fil = projeter(brut, adresse);
        if (fil) uniques.set(fil.id, fil);
      }
    }
    // L’affichage reste ordonné lors d’un changement optimiste de section.
    return [...uniques.values()].sort(
      (a, b) =>
        b.date - a.date ||
        b.compte - a.compte ||
        Number(a.original < b.original) - Number(a.original > b.original),
    );
  }
  return { selection: creerSelection(lancer), lignes };
}
