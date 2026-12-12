import { createSignal, onSettled, Show } from "solid-js";
import { readLogs } from "../sync";
import styles from "./admin.module.css";

/** Dernières lignes du journal du serveur, adresses masquées par le serveur. */
export default function Journal(props: { token: string }) {
  const [lignes, retenir] = createSignal<string[]>();
  const [erreur, signaler] = createSignal("");
  async function lire() {
    try {
      retenir(await readLogs(props.token));
      signaler("");
    } catch (cause) {
      signaler(
        cause instanceof Error ? cause.message : "Le serveur est indisponible.",
      );
    }
  }
  onSettled(() => void lire());
  return (
    <section aria-labelledby="titre-journal">
      <h2 id="titre-journal">Journal</h2>
      <button
        type="button"
        class={styles.secondary}
        onClick={() => void lire()}
      >
        Actualiser
      </button>
      <Show when={erreur()}>
        <p role="alert">{erreur()}</p>
      </Show>
      <Show when={lignes()} fallback={<p>Lecture du journal…</p>}>
        {(lues) => (
          <Show when={lues().length} fallback={<p>Le journal est vide.</p>}>
            <pre
              class={styles.journal}
              role="log"
              aria-label="Journal du serveur"
            >
              {lues().join("\n")}
            </pre>
          </Show>
        )}
      </Show>
    </section>
  );
}
