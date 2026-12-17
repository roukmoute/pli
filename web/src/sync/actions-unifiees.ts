import { request } from "./api";
import { appliquerIndicateur } from "./indicateurs";
import {
  creerOperations,
  type Operations,
  type TypeOperation,
} from "./operations";
import type { Pile } from "./piles";
import type { BoiteReception, FilRecu } from "./reception-unifiee";
import { creerSelection } from "./selection";
import type { DestinationTri } from "./tri-api";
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
  /** Vue où les cibles sont désignées, dans chacune de leurs boîtes. */
  vue: string = "reception",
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
  async function lancer(
    type: TypeOperation,
    ids: string[],
    _dossier?: number,
    vers?: DestinationTri,
    pile?: Pile,
  ) {
    const lot = [...grouper(ids)].map(async ([compte, cibles]) => {
      const permise = boites().some((b) => b.id === compte);
      const refusees = permise
        ? await file(compte).lancer({ type, vue, cibles, vers, pile })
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
  function lignes(fils: FilRecu[]) {
    const adresses = new Map(boites().map((b) => [b.id, b.adresse]));
    const lignes = [];
    for (const source of fils) {
      const adresse = adresses.get(source.compte);
      if (adresse) {
        const fil = projeter(source, adresse);
        if (fil) lignes.push(fil);
      }
    }
    return lignes;
  }
  return { selection: creerSelection(lancer), lignes };
}
export type ActionsUnifiees = ReturnType<typeof actionsUnifiees>;
