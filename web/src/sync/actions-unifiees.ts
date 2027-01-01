import { requeteDe } from "./api";
import type { Confirmations } from "./confirmations";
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

export { requeteDe };

export const cle = (compte: number, fil: string) => `${compte}:${fil}`;
// Une lettre archivée, supprimée ou classée ailleurs quitte la liste dès le geste.
const DEPARTS: ReadonlySet<TypeOperation> = new Set([
  "archiver",
  "corbeille",
  "changer_destination",
]);
/** Chemin d’un fil réuni dans sa boîte, ouvert sur sa lettre quand elle est connue. */
export function cheminDuFil(fil: { original: string; message?: string }) {
  const lettre = fil.message
    ? `/message/${encodeURIComponent(fil.message)}`
    : "";
  return `/fil/${encodeURIComponent(fil.original)}${lettre}`;
}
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
  boites: () => Pick<BoiteReception, "id" | "adresse">[],
  requete = requeteDe,
  /** Vue où les cibles sont désignées, dans chacune de leurs boîtes. */
  vue: string = "reception",
  commencer?: Confirmations["commencer"],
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
    destination?: number,
    vers?: DestinationTri,
    pile?: Pile,
  ) {
    const terminer = commencer?.({ type, pile });
    const lot = [...grouper(ids)].map(async ([compte, cibles]) => {
      const permise = boites().some((b) => b.id === compte);
      const refusees = permise
        ? await file(compte).lancer({
            type,
            vue,
            cibles,
            vers,
            pile,
            destination,
          })
        : cibles;
      return refusees.map((id) => cle(compte, id));
    });
    const refusees = (await Promise.all(lot)).flat();
    terminer?.(ids.length - refusees.length);
    return refusees;
  }
  function projeter(source: FilRecu, adresse: string) {
    let fil: Fil = source;
    for (const attente of file(source.compte).enAttente()) {
      if (!attente.cibles.includes(source.id)) continue;
      if (
        DEPARTS.has(attente.type) ||
        (vue === "reception" &&
          attente.type === "marquer_pile" &&
          attente.pile === "repondre_plus_tard")
      )
        return;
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
  return { selection: creerSelection(lancer), lignes, lancer };
}
export type ActionsUnifiees = ReturnType<typeof actionsUnifiees>;
