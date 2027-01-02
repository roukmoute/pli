import type { JSX } from "@solidjs/web";
import { createSignal, For, onSettled, Show } from "solid-js";
import { t } from "../../i18n";
import { Icone } from "../../icons/Icone";
import type { Etape, Suivi, Workflow } from "../../sync/workflows";
import styles from "./workflows.module.css";

export const titreEtape = (etape: Etape) => etape.nom || t("workflowUntitled");

export function Panneau(props: {
  titre: string;
  ancre?: DOMRect;
  fermer: () => void;
  children: JSX.Element;
}) {
  let element!: HTMLDialogElement;
  onSettled(() => {
    element.showModal();
    return () => element.close();
  });
  const position = () => {
    const ancre = props.ancre;
    if (!ancre) return {};
    return {
      "--droite": `${ancre.right}px`,
      "--haut": `${ancre.top}px`,
      "--bas": `${ancre.bottom}px`,
    };
  };
  return (
    <dialog
      ref={element}
      class={styles.panneau}
      style={position()}
      aria-label={props.titre}
      data-ancre={props.ancre ? "oui" : undefined}
      data-dessus={
        props.ancre && props.ancre.bottom > window.innerHeight / 2
          ? "oui"
          : undefined
      }
      onCancel={(e) => {
        e.preventDefault();
        props.fermer();
      }}
      onPointerDown={(e) => {
        if (e.target === element) props.fermer();
      }}
    >
      <div>
        <header>
          <strong>{props.titre}</strong>
          <button
            type="button"
            aria-label={t("cancel")}
            onClick={() => props.fermer()}
          >
            <Icone nom="fermer" libelle={t("cancel")} />
          </button>
        </header>
        {props.children}
      </div>
    </dialog>
  );
}

export function Saisie(props: {
  initial: string;
  libelle: string;
  valider: (nom: string) => void;
  annuler?: () => void;
  occupe: boolean;
  children?: JSX.Element;
}) {
  const [nom, changer] = createSignal(props.initial);
  let saisie!: HTMLInputElement;
  onSettled(() => {
    saisie.focus();
    saisie.select();
  });
  return (
    <form
      class={styles.saisie}
      onSubmit={(e) => {
        e.preventDefault();
        if (nom().trim()) props.valider(nom().trim());
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && props.annuler) {
          e.preventDefault();
          e.stopPropagation();
          props.annuler();
        }
      }}
    >
      <input
        required
        maxlength={100}
        ref={saisie}
        value={nom()}
        onInput={(e) => changer(e.currentTarget.value)}
        placeholder={props.libelle}
        aria-label={props.libelle}
      />
      <Show
        when={props.annuler}
        fallback={
          <>
            {props.children}
            <button
              type="submit"
              class={styles.valider}
              disabled={props.occupe || !nom().trim()}
            >
              {t("save")}
            </button>
          </>
        }
      >
        <button
          type="submit"
          aria-label={t("save")}
          disabled={props.occupe || !nom().trim()}
        >
          <Icone nom="coche" libelle={t("save")} />
        </button>
        <button type="button" aria-label={t("cancel")} onClick={props.annuler}>
          <Icone nom="fermer" libelle={t("cancel")} />
        </button>
      </Show>
    </form>
  );
}

export function ChangerEtape(props: {
  suivi: Suivi;
  compte: number;
  workflow: Workflow;
  etape: Etape;
  fil: string;
  titre: string;
}) {
  function changer(select: HTMLSelectElement) {
    const cible = Number(select.value);
    // Garder le choix confirmé tant que la requête est en cours, y compris en cas d'erreur.
    select.value = String(props.etape.id);
    if (cible)
      void props.suivi.agir(
        props.compte,
        { action: "classer", etape: cible, fils: [props.fil] },
        "workflowMoved",
      );
    else
      void props.suivi.agir(
        props.compte,
        { action: "retirer", workflow: props.workflow.id, fil: props.fil },
        "workflowRemoved",
      );
  }
  return (
    <select
      disabled={props.suivi.occupe()}
      aria-label={`${t("workflowStage")} · ${props.titre}`}
      value={String(props.etape.id)}
      onChange={(e) => changer(e.currentTarget)}
    >
      <For each={props.workflow.etapes} keyed={(e) => e.id}>
        {(etape) => (
          <option value={String(etape().id)}>{titreEtape(etape())}</option>
        )}
      </For>
      <option value="">{t("workflowRemove")}</option>
    </select>
  );
}

export function Indisponible(props: { relire: () => void }) {
  return (
    <p role="alert">
      {t("workflowLoadError")}{" "}
      <button type="button" onClick={() => props.relire()}>
        {t("retry")}
      </button>
    </p>
  );
}
