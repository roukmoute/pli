import { onSettled } from "solid-js";
import { t } from "../i18n";
import { Dialogue } from "./Archives";
import styles from "./lecture.module.css";

/**
 * Lecteur de pièces, chargé au premier aperçu. Une image ou un texte s’y montre
 * dans un cadre `sandbox` sans aucun droit. Un PDF a besoin du lecteur du
 * navigateur, que ce cadre bloque : il garde un cadre ordinaire, et le navigateur
 * l’affiche sans jamais l’exécuter comme une page.
 */
export default function LecteurPiece(props: {
  nom: string;
  fichier: Blob;
  fermer: () => void;
}) {
  const adresse = URL.createObjectURL(props.fichier);
  onSettled(() => () => URL.revokeObjectURL(adresse));
  return (
    <Dialogue
      titre={props.nom}
      renoncer={props.fermer}
      fermeture={t("closePreview")}
      apercu
    >
      <iframe
        class={styles.apercuPiece}
        title={`${t("previewOf")} ${props.nom}`}
        sandbox={props.fichier.type === "application/pdf" ? undefined : ""}
        referrerpolicy="no-referrer"
        src={adresse}
      />
    </Dialogue>
  );
}
