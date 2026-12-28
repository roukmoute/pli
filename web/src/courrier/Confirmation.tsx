import { createContext, createEffect, Show } from "solid-js";
import { t } from "../i18n";
import type { Bilan, Confirmations } from "../sync/confirmations";
import { annonceDepart } from "./annonces-departs";
import styles from "./courrier.module.css";

/** Même emplacement pour les commandes qui ne passent pas par la sélection. */
export const ConfirmerGeste = createContext<Confirmations["preparer"]>(
  () => () => {},
);

function libelle(bilan: Bilan) {
  if ("avis" in bilan) return t(bilan.avis);
  const { type, nombre, message, pile } = bilan;
  if (message)
    return t(type === "corbeille" ? "messageTrashed" : "messageJunked");
  if (type === "vider_dossier") return t("folderEmptied");
  const texte = annonceDepart(type, nombre);
  if (!pile) return texte;
  return `${texte} ${t(pile === "de_cote" ? "setAside" : "replyLater")}`;
}

/** Reste sous la barre au retour du fil, sans prendre le focus ni intercepter de clic. */
export function Confirmation(props: { confirmations: Confirmations }) {
  createEffect(props.confirmations.derniere, (bilan) => {
    if (!bilan) return;
    const fin = window.setTimeout(props.confirmations.effacer, 3500);
    return () => window.clearTimeout(fin);
  });
  return (
    <div class={styles.retourGeste} aria-live="polite" aria-atomic="true">
      <Show when={props.confirmations.derniere()}>
        {(bilan) => (
          <p data-confirmation class={styles.confirmation}>
            {libelle(bilan())}
          </p>
        )}
      </Show>
    </div>
  );
}
