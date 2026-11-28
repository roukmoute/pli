import { type CleLibelle, t } from "../i18n";
import type { Dossier } from "../sync";
import type { Etat } from "../sync/ressource";

/** Nom d’usage de chaque rôle, tel que le menu le présente. */
export const usages: Record<NonNullable<Dossier["role"]>, CleLibelle> = {
  inbox: "inbox",
  drafts: "drafts",
  sent: "sent",
  archive: "archives",
  junk: "junk",
  trash: "trash",
};

/**
 * Nom affiché d’un dossier. Celui qui tient un rôle, le premier que la messagerie
 * annonce sous ce rôle, porte partout le nom d’usage que lui donne le menu : c’est
 * lui que le menu ouvre et que visent les commandes. Un autre dossier du même rôle
 * et un dossier personnel gardent le nom que leur donne la messagerie.
 */
export function nomDossier(catalogue: Etat<Dossier[]>, dossier: Dossier) {
  const { role } = dossier;
  if (role === null || catalogue.statut !== "pret") return dossier.path;
  const titulaire = catalogue.valeur.find((d) => d.role === role);
  return titulaire?.id === dossier.id ? t(usages[role]) : dossier.path;
}
