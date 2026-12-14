import { createSignal, createUniqueId, For, Show } from "solid-js";
import { annonces } from "../components/Annonces";
import styles from "../courrier/courrier.module.css";
import { t } from "../i18n";
import { ApiError } from "../sync/api";
import { reconnecterBoite } from "../sync/federation";
import type { BoiteAReconnecter } from "../sync/session";

type Reconnecter = (id: number, secret: string) => Promise<void>;

/**
 * Les boîtes dont la messagerie refuse le secret enregistré, chacune avec son formulaire :
 * le nouveau secret la reconnecte sans changer la boîte affichée ni bloquer les autres.
 */
export function Reconnexions(props: {
  boites?: BoiteAReconnecter[];
  reconnecter?: Reconnecter;
}) {
  const [faites, marquer] = createSignal<number[]>([]);
  const restantes = () =>
    (props.boites ?? []).filter((boite) => !faites().includes(boite.id));
  return (
    <For each={restantes()}>
      {(boite) => (
        <Reconnexion
          boite={boite}
          reconnecter={props.reconnecter ?? reconnecterBoite}
          faite={() => marquer((avant) => [...avant, boite.id])}
        />
      )}
    </For>
  );
}

function Reconnexion(props: {
  boite: BoiteAReconnecter;
  reconnecter: Reconnecter;
  faite: () => void;
}) {
  const titre = createUniqueId();
  const [erreur, signaler] = createSignal("");
  const [occupe, occuper] = createSignal(false);
  // Deux envois peuvent partir avant que Solid applique `occupe` au rendu suivant.
  let enCours = false;
  async function envoyer(form: HTMLFormElement) {
    if (enCours) return;
    enCours = true;
    occuper(true);
    signaler("");
    try {
      await props.reconnecter(
        props.boite.id,
        String(new FormData(form).get("secret")),
      );
      annonces.annoncer(`${t("reconnectDone")} ${props.boite.adresse}`);
      props.faite();
    } catch (cause) {
      signaler(
        cause instanceof ApiError && cause.status === 401
          ? t("reconnectInvalid")
          : t("connectionInterrupted"),
      );
      enCours = false;
      occuper(false);
    }
  }
  return (
    <form
      class={styles.reconnexion}
      aria-labelledby={titre}
      onSubmit={(e) => {
        e.preventDefault();
        void envoyer(e.currentTarget);
      }}
    >
      <p id={titre}>
        {t("reconnectNeeded")} <strong>{props.boite.adresse}</strong>
      </p>
      <label>
        {t("reconnectSecret")}
        <input
          name="secret"
          type="password"
          autocomplete="current-password"
          required
        />
      </label>
      <button type="submit" disabled={occupe()}>
        {t("reconnect")}
      </button>
      <Show when={erreur()}>
        <p role="alert">{erreur()}</p>
      </Show>
    </form>
  );
}
