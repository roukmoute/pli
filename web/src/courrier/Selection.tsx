import { createSignal, For, flush, Show } from "solid-js";
import { type CleLibelle, t } from "../i18n";
import type { Courrier, Vue } from "../sync";
import type { Partance } from "../sync/departs";
import { PILES } from "../sync/piles";
import { dossierDeVue } from "../sync/roles";
import type { Selection } from "../sync/selection";
import { Confirmation } from "./Archives";
import { CommandesDepart, porteeDefinitive } from "./Commandes";
import styles from "./courrier.module.css";
import { nomDossier } from "./noms";
import { PaletteSelection } from "./PaletteSelection";

// Annonce de chaque départ que la messagerie n’a pas encore confirmé.
const attentes: Partial<Record<Partance["type"], CleLibelle>> = {
  archiver: "archivePending",
  corbeille: "trashPending",
  restaurer: "restorePending",
  supprimer_definitivement: "deletePending",
  deplacer: "movePending",
  copier: "copyPending",
  vers_indesirables: "junkPending",
  sortir_des_indesirables: "notJunkPending",
  changer_destination: "filePending",
};

function EnPartance(props: { partance: Partance }) {
  return (
    <span class={styles.partance}>
      <Show when={attentes[props.partance.type]} fallback={t("emptyPending")}>
        {(cle) => (
          <>
            {t(cle())} {props.partance.nombre}{" "}
            {t(props.partance.nombre === 1 ? "thread" : "threads")}.
          </>
        )}
      </Show>
    </span>
  );
}

export function BarreSelection(props: {
  fils: { id: string; non_lu: boolean }[];
  selection: Selection;
  courrier: Courrier;
  vue: Vue;
  /** Nombre de fils de la liste entière. */
  total?: number;
  /** Départs que la messagerie n’a pas fini de traiter depuis cette liste. */
  enPartance: Partance[];
  /** Reçoit le focus quand la liste s’est vidée. */
  titre: HTMLElement;
}) {
  const selection = props.selection;
  const ids = () => props.fils.map((f) => f.id);
  const lot = () => ids().filter((id) => selection.choisis().has(id));
  const nombre = () => lot().length;
  const total = () => props.fils.length;
  const [vidage, proposerVidage] = createSignal(false);
  // La Corbeille et les Indésirables se vident d’un geste, confirmé.
  const videable = () => {
    const dossier = dossierDeVue(props.courrier.dossiers.etat(), props.vue);
    const jetable = dossier?.role === "trash" || dossier?.role === "junk";
    return jetable && props.total ? dossier : undefined;
  };
  let controlePage!: HTMLInputElement;
  // Le lot quitte la sélection dès le geste et ses commandes disparaissent avec lui.
  // Le focus qu’elles portaient rejoint la case de la page, ou le titre d’une liste vidée.
  function rendreFocus() {
    flush();
    if (document.activeElement !== document.body) return;
    const cible = controlePage.isConnected ? controlePage : props.titre;
    cible.focus({ preventScroll: true });
  }
  // Les piles rangent les fils d’une destination, ou d’une pile à l’autre.
  const empilable = () =>
    ["reception", "flux", "justificatifs"].includes(props.vue) ||
    PILES.some((p) => p.marque === props.vue);
  function vider() {
    proposerVidage(false);
    void selection.vider(props.vue);
    rendreFocus();
  }
  return (
    <div class={styles.selection} data-actif={nombre() ? "oui" : undefined}>
      <Show when={total()}>
        <label class={styles.touteLaPage}>
          <input
            ref={controlePage}
            type="checkbox"
            checked={nombre() === total()}
            prop:indeterminate={nombre() > 0 && nombre() < total()}
            onChange={(e) => selection.cocher(ids(), e.currentTarget.checked)}
          />
          {t("selectPage")}
        </label>
      </Show>
      <span role="status" aria-live="polite" aria-atomic="true">
        <Show when={total()}>
          {nombre()} {t(nombre() === 1 ? "selectedThread" : "selectedThreads")}{" "}
          {t("selectionOf")} {total()}
        </Show>
        <For each={props.enPartance} keyed={(partance) => partance.type}>
          {(partance) => <EnPartance partance={partance()} />}
        </For>
      </span>
      <Show when={nombre()}>
        <PaletteSelection
          selection={selection}
          fils={props.fils}
          lot={lot}
          empilable={empilable()}
          apres={rendreFocus}
        >
          <CommandesDepart
            class={styles.boutonLot}
            courrier={props.courrier}
            vue={props.vue}
            cibles={lot}
            portee="selection"
            apres={rendreFocus}
            raccourcis
          />
        </PaletteSelection>
      </Show>
      <Show when={videable()}>
        {(dossier) => (
          <>
            <button
              class={styles.boutonLot}
              type="button"
              onClick={() => proposerVidage(true)}
            >
              {t("emptyFolder")}
            </button>
            <Show when={vidage()}>
              <Confirmation
                titre={t("emptyFolder")}
                portee={porteeDefinitive(
                  props.total as number,
                  nomDossier(props.courrier.dossiers.etat(), dossier()),
                )}
                confirmer={vider}
                renoncer={() => proposerVidage(false)}
              />
            </Show>
          </>
        )}
      </Show>
      <Show when={selection.echecs()}>
        {(n) => (
          <span role="alert">
            {t("flagsUnconfirmed")} {n()} {t(n() === 1 ? "thread" : "threads")}.
          </span>
        )}
      </Show>
      <Show when={selection.vidageRefuse()}>
        <span role="alert">{t("emptyUnconfirmed")}</span>
      </Show>
    </div>
  );
}
