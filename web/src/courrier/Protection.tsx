import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  Show,
} from "solid-js";
import { t } from "../i18n";
import type { Entete, Lectures } from "../sync/lecture";
import styles from "./protection.module.css";
import { examiner } from "./traceurs";

function traces(cache: Lectures, id: string) {
  const corps = cache.corps.connu(id);
  if (corps?.statut !== "pret" || corps.valeur.etat !== "disponible") return [];
  return [...examiner(corps.valeur.contenu).traceurs];
}

function Bouclier() {
  return (
    <svg viewBox="0 0 48 50" fill="currentColor" aria-hidden="true">
      <path d="M5 1h38q4 0 4 4v17c0 12-10 23-23 27C11 45 1 34 1 22V5q0-4 4-4Z" />
      <g fill="white">
        <path d="M8 23l4-11q1-3 5-2l3 .8 1 5h6l1-5 3-.8q4-1 5 2l4 11-11 7h-3v-6a2 2 0 0 0-4 0v6h-3Z" />
        <circle
          cx="15"
          cy="29"
          r="8"
          stroke="currentColor"
          stroke-width="1.5"
        />
        <circle
          cx="33"
          cy="29"
          r="8"
          stroke="currentColor"
          stroke-width="1.5"
        />
      </g>
      <g
        fill="none"
        stroke="currentColor"
        stroke-linecap="round"
        stroke-width="2.8"
      >
        <path d="M11 29a4 4 0 0 1 5-4m13 4a4 4 0 0 1 5-4" />
      </g>
    </svg>
  );
}

export function Insigne(props: { cache: Lectures; id: string }) {
  return (
    <Show when={traces(props.cache, props.id).length}>
      <span class={styles.insigne} title={t("spyBadge")}>
        <Bouclier />
      </span>
    </Show>
  );
}

function Explication(props: {
  messages: { message: Entete; services: string[] }[];
}) {
  const [ouvert, ouvrir] = createSignal(false);
  const id = createUniqueId();
  let panneau!: HTMLDivElement;
  let bouton!: HTMLButtonElement;
  createEffect(ouvert, (visible) => {
    if (!visible) return;
    function ailleurs(e: Event) {
      if (!panneau.contains(e.target as Node)) ouvrir(false);
    }
    function quitter(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      ouvrir(false);
      bouton.focus({ preventScroll: true });
    }
    document.addEventListener("pointerdown", ailleurs);
    document.addEventListener("keydown", quitter, true);
    return () => {
      document.removeEventListener("pointerdown", ailleurs);
      document.removeEventListener("keydown", quitter, true);
    };
  });
  return (
    <div class={styles.bandeau} ref={panneau}>
      <button
        type="button"
        ref={bouton}
        aria-controls={id}
        aria-expanded={ouvert() ? "true" : "false"}
        onClick={() => ouvrir(!ouvert())}
      >
        <Bouclier />
        <span>{t("spyProtected")}</span>
        <span class={styles.bascule} aria-hidden="true">
          {ouvert() ? "×" : "?"}
        </span>
      </button>
      <div id={id} class={styles.details} hidden={!ouvert()}>
        <p>{t("spyExplanation")}</p>
        <For each={props.messages}>
          {({ message, services }) => (
            <p>
              <strong>
                {message.nom || message.adresse || t("unknownSender")}
              </strong>{" "}
              ·{" "}
              {services.map((service) => service || t("spyUnknown")).join(", ")}
            </p>
          )}
        </For>
        <p>{t("spyRisk")}</p>
        <p>{t("spyProtection")}</p>
        <details>
          <summary>{t("spyMore")}</summary>
          <p>{t("spyLimits")}</p>
        </details>
      </div>
    </div>
  );
}

export function BandeauProtection(props: {
  cache: Lectures;
  messages: Entete[];
}) {
  const concernes = createMemo(() =>
    props.messages
      .map((message) => ({
        message,
        services: traces(props.cache, message.id),
      }))
      .filter((item) => item.services.length),
  );
  return (
    <Show when={concernes().length}>
      <Explication messages={concernes()} />
    </Show>
  );
}
