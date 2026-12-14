import { type CleLibelle, t } from "../i18n";
import type { Depart } from "../sync/selection";

// Ce que chaque départ fait des fils, au singulier puis au pluriel.
const FAITS: Record<Depart | "copier", readonly [CleLibelle, CleLibelle]> = {
  archiver: ["doneArchivedOne", "doneArchivedMany"],
  corbeille: ["doneTrashedOne", "doneTrashedMany"],
  restaurer: ["doneRestoredOne", "doneRestoredMany"],
  supprimer_definitivement: ["doneDeletedOne", "doneDeletedMany"],
  deplacer: ["doneMovedOne", "doneMovedMany"],
  copier: ["doneCopiedOne", "doneCopiedMany"],
  vers_indesirables: ["doneJunkOne", "doneJunkMany"],
  sortir_des_indesirables: ["doneNotJunkOne", "doneNotJunkMany"],
  changer_destination: ["filedOne", "filedMany"],
};

/** Annonce d’un départ lancé, pour un lecteur d’écran : « 3 fils archivés ». */
export function annonceDepart(type: Depart | "copier", nombre: number) {
  const [un, plusieurs] = FAITS[type];
  return `${nombre} ${t(nombre === 1 ? un : plusieurs)}`;
}
