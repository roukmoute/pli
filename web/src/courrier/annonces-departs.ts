import { type CleLibelle, t } from "../i18n";
import type { TypeOperation } from "../sync/operations";

type ActionFil = Exclude<TypeOperation, "vider_dossier">;

// Libellés des actions sur les fils, au singulier puis au pluriel.
const FAITS: Record<ActionFil, readonly [CleLibelle, CleLibelle]> = {
  lu: ["doneReadOne", "doneReadMany"],
  non_lu: ["doneUnreadOne", "doneUnreadMany"],
  etoile: ["doneStarredOne", "doneStarredMany"],
  sans_etoile: ["doneUnstarredOne", "doneUnstarredMany"],
  marquer_pile: ["doneStackedOne", "doneStackedMany"],
  retirer_pile: ["doneUnstackedOne", "doneUnstackedMany"],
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

/** Libellé commun aux confirmations et aux annonces du lecteur d’écran : « 3 fils archivés ». */
export function annonceDepart(type: ActionFil, nombre: number) {
  const [un, plusieurs] = FAITS[type];
  return `${nombre} ${t(nombre === 1 ? un : plusieurs)}`;
}
