import type { JSX } from "@solidjs/web";
import { For, Show } from "solid-js";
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

// Les commandes propres à la boîte restent dans la même rangée que les
// actions communes. La fermeture reste accessible hors du défilement tactile.
export function PaletteSelection(props: {
  selection: Selection;
  lot: () => string[];
  empilable: boolean;
  apres?: () => void;
  children: JSX.Element;
}) {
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
                  onClick={() => empiler(pile)}
                  {...raccourciDe(nom)}
                >
                  <Icone nom={pile.icone} libelle={t(pile.action)} />
                  {t(pile.court)}
                  <IndiceTouche nom={nom} />
                </button>
              );
            }}
          </For>
        </Show>
        <For each={[true, false]}>
          {(lu) => {
            const nom = lu ? "luSelection" : "nonLuSelection";
            const libelle = () => t(lu ? "markRead" : "markUnread");
            return (
              <button
                class={styles.boutonLot}
                type="button"
                aria-label={libelle()}
                onClick={() => marquer(lu)}
                {...raccourciDe(nom)}
              >
                <Icone nom={lu ? "lu" : "nonLu"} libelle={libelle()} />
                {t(lu ? "read" : "unread")}
                <IndiceTouche nom={nom} />
              </button>
            );
          }}
        </For>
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
