import type { JSX } from "@solidjs/web";
import { For, Show } from "solid-js";
import { Avatar } from "../components/Avatar";
import { t } from "../i18n";
import { formateur } from "../i18n/dates";
import { Icone } from "../icons/Icone";
import type { Fil } from "../sync";
import type { Selection } from "../sync/selection";
import styles from "./courrier.module.css";
import { EtiquetteBoite, type Repere } from "./Etiquettes";

export const dates = formateur({
  day: "numeric",
  month: "short",
  year: "numeric",
});
const reperes = [
  ["piece_jointe", "pieceJointe", "attachment"],
  ["repondu", "repondre", "answered"],
  ["transfere", "transferer", "forwarded"],
] as const;

/** Nom à afficher pour l’expéditeur d’un fil. */
export function nomDe(fil: Fil) {
  return fil.expediteur.nom || fil.expediteur.adresse || t("unknownSender");
}

/** Objet du fil, ou la mention qui en tient lieu. */
export function objetDe(fil: Fil) {
  return fil.objet || t("noSubject");
}

/** Avatar du fil : il se coche pour ajouter le fil à la sélection. */
export function Portrait(props: { fil: Fil; selection: Selection }) {
  return (
    <label class={styles.portrait}>
      <input
        type="checkbox"
        aria-label={`${t("select")} ${objetDe(props.fil)}`}
        checked={props.selection.choisis().has(props.fil.id)}
        onChange={(e) =>
          props.selection.cocher([props.fil.id], e.currentTarget.checked)
        }
      />
      <span aria-hidden="true">
        <Avatar nom={nomDe(props.fil)} />
      </span>
      <span aria-hidden="true" class={styles.coche}>
        ✓
      </span>
    </label>
  );
}

export function Ligne(props: {
  fil: Fil;
  focus: () => void;
  ouvrir: () => void;
  selection: Selection;
  /** Début et fin d’un glisser de cette ligne vers un dossier. */
  glisser: (enCours: boolean) => void;
  /** Sans extrait ni repères : expéditeur, objet et date. */
  compacte?: boolean;
  boite?: Repere;
  /** Commandes propres à la ligne, placées après l’étoile. */
  children?: JSX.Element;
}) {
  const nom = () => nomDe(props.fil);
  const date = () => new Date(props.fil.date * 1000);
  const coche = () => props.selection.choisis().has(props.fil.id);
  const objet = () => objetDe(props.fil);
  return (
    <li
      class={styles.rangee}
      data-choisi={coche() ? "oui" : undefined}
      data-compacte={props.compacte ? "oui" : undefined}
      draggable={props.boite ? "false" : "true"}
      onDragStart={(e) => {
        if (e.dataTransfer) e.dataTransfer.effectAllowed = "copyMove";
        props.glisser(true);
      }}
      onDragEnd={() => props.glisser(false)}
    >
      <Portrait fil={props.fil} selection={props.selection} />
      <button
        type="button"
        class={styles.ligne}
        data-fil={props.fil.id}
        onFocus={props.focus}
        onClick={props.ouvrir}
      >
        <span class={styles.sr}>{t(props.fil.non_lu ? "unread" : "read")}</span>
        <span class={styles.correspondant}>{nom()}</span>
        <span id={`objet-${props.fil.id}`} class={styles.objet}>
          {objet()}
        </span>
        <Show when={!props.compacte}>
          <span class={styles.extrait}>{props.fil.extrait}</span>
          <span class={styles.indicateurs}>
            <Show when={props.fil.attente?.lu}>
              <span class={styles.attente}>{t("pending")}</span>
            </Show>
            <For each={reperes}>
              {([champ, icone, libelle]) => (
                <Show when={props.fil[champ]}>
                  <Icone nom={icone} libelle={t(libelle)} />
                </Show>
              )}
            </For>
            <span class={styles.nombre}>
              {props.fil.nombre_messages}
              <span class={styles.sr}>
                {" "}
                {t(
                  props.fil.nombre_messages === 1
                    ? "messageWord"
                    : "messagesWord",
                )}
              </span>
            </span>
          </span>
        </Show>
        <span class={styles.date}>
          <Show when={props.boite}>
            {(boite) => (
              <>
                <EtiquetteBoite boite={boite()} />
                <span class={styles.sr}>
                  {t("mailboxNamed")} {boite().adresse}
                </span>
              </>
            )}
          </Show>
          <time datetime={date().toISOString()}>{dates().format(date())}</time>
        </span>
      </button>
      <button
        type="button"
        class={styles.etoile}
        aria-label={t("star")}
        aria-describedby={`objet-${props.fil.id} attente-${props.fil.id}`}
        aria-pressed={props.fil.etoile ? "true" : "false"}
        data-attente={props.fil.attente?.etoile ? "oui" : undefined}
        onClick={() =>
          void props.selection.marquer(
            [props.fil.id],
            "etoile",
            !props.fil.etoile,
          )
        }
      >
        <Icone nom="etoile" libelle={t("star")} />
        <Show when={props.fil.attente?.etoile}>
          <span id={`attente-${props.fil.id}`} class={styles.sr}>
            {t("pending")}
          </span>
        </Show>
      </button>
      {props.children}
    </li>
  );
}
