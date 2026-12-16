import { t } from "../i18n";
import { ApiError } from "../sync/api";
import { manque } from "../sync/mes-fichiers";
import { ecrireTaille } from "./taille";

/** Message d’un refus ou d’une panne de « Mes fichiers ». */
export function messageMesFichiers(erreur: unknown): string {
  const espace = manque(erreur);
  if (espace)
    return `${t("myFilesFull")} ${t("myFilesNeeded")} ${ecrireTaille(espace.necessaire)} · ${t("myFilesFree")} ${ecrireTaille(espace.libre)}`;
  const code = erreur instanceof ApiError ? erreur.code : undefined;
  if (code === "nom_pris") return t("myFilesNameTaken");
  if (code === "nom_invalide") return t("myFilesInvalidName");
  if (code === "version_perimee") return t("myFilesChanged");
  if (code === "disque_plein") return t("myFilesServerFull");
  return t("myFilesUnavailable");
}
