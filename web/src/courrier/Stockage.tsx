import { createSignal, Show } from "solid-js";
import { t } from "../i18n";
import type { CacheDisque } from "../sync/cache";
import styles from "./courrier.module.css";

type Enregistrer = () => Promise<string | undefined>;

/** Faute de place sur l’appareil, la saisie peut partir en ligne. */
function StockagePlein(props: { enregistrer: Enregistrer }) {
  const [issue, noter] = createSignal<string>();
  const [occupe, occuper] = createSignal(false);
  async function enregistrer() {
    occuper(true);
    noter(undefined);
    try {
      noter((await props.enregistrer()) ?? t("draftsSavedOnline"));
    } finally {
      occuper(false);
    }
  }
  return (
    <div class={styles.stockage} role="status">
      <p>{t("storageFull")}</p>
      <button
        type="button"
        disabled={occupe()}
        onClick={() => void enregistrer()}
      >
        {t("saveDraftsOnline")}
      </button>
      <Show when={issue()}>{(texte) => <p>{texte()}</p>}</Show>
    </div>
  );
}

/** État du stockage local d’un appareil de confiance, quand il ne suit plus. */
export function EtatStockage(props: {
  disque?: Pick<CacheDisque, "plein" | "sature" | "evince">;
  enregistrer: Enregistrer;
}) {
  return (
    <>
      <Show when={props.disque?.evince}>
        <p class={styles.stockage} role="status">
          {t("storageEvicted")}
        </p>
      </Show>
      <Show
        when={props.disque?.plein()}
        fallback={
          <Show when={props.disque?.sature()}>
            <p role="status">{t("cacheFull")}</p>
          </Show>
        }
      >
        <StockagePlein enregistrer={props.enregistrer} />
      </Show>
    </>
  );
}
