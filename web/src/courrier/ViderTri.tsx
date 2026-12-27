import { createSignal, createUniqueId, Show } from "solid-js";
import { t } from "../i18n";
import { Icone } from "../icons/Icone";
import type { Tri } from "../sync";
import styles from "./tri.module.css";

export function ViderTri(props: {
  tri: Tri;
  boite?: string;
  disponible: boolean;
  commencer: () => void;
}) {
  const titre = createUniqueId();
  let dialogue!: HTMLDialogElement;
  let revision: number;
  const [etat, publier] = createSignal<"repos" | "envoi" | "erreur" | "vide">(
    "repos",
  );

  function confirmer() {
    const page = props.tri.attente.valeur();
    if (!page) return;
    // La révision affichée reste celle que la personne a choisi de vider,
    // même si une autre page ou une arrivée SSE actualise le tri entre-temps.
    revision = page.revision;
    publier("repos");
    dialogue.showModal();
  }
  async function vider() {
    dialogue.close();
    props.commencer();
    publier("envoi");
    const ok = await props.tri.vider(revision);
    publier(ok ? "vide" : "erreur");
  }

  return (
    <>
      <Show when={props.disponible}>
        <button
          class={styles.vider}
          type="button"
          onClick={confirmer}
          disabled={etat() === "envoi"}
        >
          {t("screenClear")}
        </button>
      </Show>
      <dialog
        ref={dialogue}
        aria-labelledby={titre}
        class={styles.confirmation}
      >
        <button
          type="button"
          class={styles.retour}
          onClick={() => dialogue.close()}
        >
          <span aria-hidden="true">←</span> {t("screenClearBack")}
        </button>
        <div>
          <h2 id={titre}>{t("screenClearTitle")}</h2>
          <Show when={props.boite}>
            <strong>
              <bdi>{props.boite}</bdi>
            </strong>
          </Show>
          <p>{t("screenClearScope")}</p>
          <p>{t("screenClearAgain")}</p>
          <button
            type="button"
            class={styles.jeter}
            onClick={() => void vider()}
          >
            <span aria-hidden="true">
              <Icone nom="corbeille" libelle={t("trash")} />
            </span>
            {t("screenClearAction")}
          </button>
        </div>
      </dialog>
      <Show when={etat() === "envoi"}>
        <p role="status">{t("screenClearing")}</p>
      </Show>
      <Show when={etat() === "erreur"}>
        <p role="alert">{t("screenClearFailed")}</p>
      </Show>
      <Show when={etat() === "vide" && !props.disponible}>
        <p role="status">{t("screenCleared")}</p>
      </Show>
    </>
  );
}
