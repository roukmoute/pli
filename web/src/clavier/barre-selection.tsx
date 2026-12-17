import type { JSX } from "@solidjs/web";
import { onSettled } from "solid-js";
import { t } from "../i18n";
import { nomTouche, pressions } from "./Aide";
import styles from "./clavier.module.css";
import {
  type Clavier,
  clavier,
  type NomRaccourci,
  RACCOURCIS,
} from "./raccourcis";

/** Raccourcis de la barre de sélection : chacun vaut un clic sur le bouton qui le porte. */
export const ACTIONS_SELECTION = [
  "plusTardSelection",
  "deCoteSelection",
  "luSelection",
  "nonLuSelection",
  "archiverSelection",
  "supprimerSelection",
] as const satisfies readonly NomRaccourci[];
export type ActionSelection = (typeof ACTIONS_SELECTION)[number];

/** Touches d’un raccourci au format d’`aria-keyshortcuts`, la première d’abord. */
export function toucheAria(nom: NomRaccourci) {
  return (RACCOURCIS[nom].touches as readonly string[])
    .map((touche) =>
      touche
        .split("+")
        .map((partie) =>
          partie === "shift"
            ? "Shift"
            : partie.charAt(0).toUpperCase() + partie.slice(1),
        )
        .join("+"),
    )
    .join(" ");
}

/** Attributs d’un bouton de la barre : son raccourci, lu par `lierBarreSelection`. */
export function raccourciDe(nom: ActionSelection) {
  return { "data-raccourci": nom, "aria-keyshortcuts": toucheAria(nom) };
}

/** Première touche d’un raccourci, telle que le clavier l’imprime. */
export function libelleTouche(nom: NomRaccourci) {
  return pressions(RACCOURCIS[nom].touches[0])[0].map(nomTouche).join("+");
}

/**
 * Indice de la touche, à côté du libellé. Il s’écrit en contenu CSS : ni le nom du
 * bouton ni son texte visible, que le lecteur d’écran confronte, ne le comptent.
 */
export function IndiceTouche(props: { nom: NomRaccourci }) {
  return (
    <span
      class={styles.indice}
      aria-hidden="true"
      data-touche={libelleTouche(props.nom)}
    />
  );
}

/**
 * Tant que la barre de sélection est montée, chacun de ses raccourcis clique le bouton
 * qui porte son nom. Rend de quoi les retirer.
 */
export function lierBarreSelection(
  barre: () => ParentNode | undefined,
  cible: Pick<Clavier, "lier"> = clavier,
) {
  const retraits = ACTIONS_SELECTION.map((nom) =>
    cible.lier(nom, () =>
      barre()
        ?.querySelector<HTMLButtonElement>(`[data-raccourci="${nom}"]`)
        ?.click(),
    ),
  );
  return () => {
    for (const retirer of retraits) retirer();
  };
}

/**
 * Barre d’outils de la sélection : montée dès la première ligne cochée, elle lie ses
 * raccourcis, et les retire avec elle.
 */
export function OutilsSelection(props: {
  class?: string;
  children: JSX.Element;
}) {
  let barre!: HTMLDivElement;
  onSettled(() => lierBarreSelection(() => barre));
  return (
    <div
      ref={barre}
      role="toolbar"
      aria-label={t("selectionActions")}
      class={props.class}
    >
      {props.children}
    </div>
  );
}
