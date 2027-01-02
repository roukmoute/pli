import type { JSX } from "@solidjs/web";
import { createMemo, For, Show } from "solid-js";
import {
  IndiceTouche,
  OutilsSelection,
  raccourciDe,
} from "../clavier/barre-selection";
import { annonces } from "../components/Annonces";
import { t } from "../i18n";
import { Icone } from "../icons/Icone";
import { PILES } from "../sync/piles";
import type { Selection } from "../sync/selection";
import styles from "./courrier.module.css";
import { AjouterAuWorkflow } from "./workflows/Suivi";

// Les commandes propres à la boîte restent dans la même rangée que les
// actions communes. La fermeture reste accessible hors du défilement tactile.
export function PaletteSelection(props: {
  selection: Selection;
  lot: () => string[];
  fils: { id: string; non_lu: boolean }[];
  empilable: boolean;
  reunie?: boolean;
  apres?: () => void;
  children: JSX.Element;
}) {
  // Un lot mixte, ou une sélection de recherche au-delà des lignes chargées,
  // doit permettre de choisir les deux états de lecture.
  const lecture = createMemo(() => {
    const lot = new Set(props.lot());
    const ici = props.fils.filter((fil) => lot.has(fil.id));
    if (ici.length < lot.size) return "mixte";
    if (ici.every((fil) => fil.non_lu)) return "nouveaux";
    return ici.some((fil) => fil.non_lu) ? "mixte" : "lus";
  });
  function empiler(pile: (typeof PILES)[number]) {
    void props.selection.empiler(props.lot(), pile.marque);
    annonces.annoncer(`${t("stackAdded")} ${t(pile.titre)}`);
    props.apres?.();
  }
  function marquer(lu: boolean) {
    void props.selection.marquer(props.lot(), "lu", lu);
    props.apres?.();
  }
  function fermer() {
    props.selection.aucun();
    props.apres?.();
  }
  return (
    <OutilsSelection class={styles.outilsSelection}>
      <div class={styles.actionsSelection}>
        <Show when={props.empilable}>
          <For each={PILES}>
            {(pile) => {
              const nom =
                pile === PILES[0] ? "plusTardSelection" : "deCoteSelection";
              return (
                <button
                  class={styles.boutonLot}
                  type="button"
                  aria-label={t(pile.action)}
                  title={t(pile.aide)}
                  data-principale=""
                  onClick={() => empiler(pile)}
                  {...raccourciDe(nom)}
                >
                  <Icone nom={pile.icone} libelle={t(pile.action)} />
                  {t(pile.action)}
                  <IndiceTouche nom={nom} />
                </button>
              );
            }}
          </For>
        </Show>
        <For
          each={
            lecture() === "mixte" ? [true, false] : [lecture() === "nouveaux"]
          }
        >
          {(lu) => {
            const nom = lu ? "luSelection" : "nonLuSelection";
            const libelle = () => t(lu ? "markRead" : "markUnread");
            return (
              <button
                class={styles.boutonLot}
                type="button"
                aria-label={libelle()}
                data-principale={lu || lecture() === "lus" ? "" : undefined}
                onClick={() => marquer(lu)}
                {...raccourciDe(nom)}
              >
                <Icone nom={lu ? "lu" : "nonLu"} libelle={libelle()} />
                {libelle()}
                <IndiceTouche nom={nom} />
              </button>
            );
          }}
        </For>
        <AjouterAuWorkflow
          fils={props.lot}
          reunie={props.reunie}
          terminer={fermer}
          classe={styles.boutonLot}
        />
        {props.children}
      </div>
      <button
        class={styles.fermerSelection}
        type="button"
        aria-label={t("closeSelection")}
        aria-keyshortcuts="Escape"
        onClick={fermer}
      >
        <Icone nom="fermer" libelle={t("closeSelection")} />
        <IndiceTouche nom="deselectionner" />
      </button>
    </OutilsSelection>
  );
}
