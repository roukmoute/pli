import { createSignal, onSettled, Show } from "solid-js";
import { t } from "../i18n";
import { readIntegrations, saveIntegrations } from "../sync/servers";
import styles from "./admin.module.css";

/**
 * Intégrations de l’instance : kDrive, permis ou non dans la rédaction de toutes les
 * boîtes. Chaque changement s’enregistre aussitôt ; la case suit ce que le serveur a gardé.
 */
export function ReglagesIntegrations(props: { token: string }) {
  const [kdrive, garder] = createSignal<boolean>();
  const [enregistre, annoncer] = createSignal(false);
  const [echec, echouer] = createSignal(false);
  onSettled(() => {
    readIntegrations(props.token)
      .then((lues) => garder(lues.kdrive))
      .catch(() => echouer(true));
  });
  async function permettre(voulu: boolean) {
    annoncer(false);
    echouer(false);
    try {
      const gardees = await saveIntegrations(props.token, { kdrive: voulu });
      garder(gardees.kdrive);
      annoncer(true);
    } catch {
      echouer(true);
    }
  }
  return (
    <fieldset class={styles.integrations}>
      <legend>{t("adminIntegrations")}</legend>
      <Show when={kdrive() !== undefined}>
        <label>
          <input
            type="checkbox"
            checked={kdrive()}
            onChange={(e) => void permettre(e.currentTarget.checked)}
          />
          {t("adminKdrive")}
        </label>
      </Show>
      <Show when={enregistre()}>
        <p role="status">{t("adminIntegrationsSaved")}</p>
      </Show>
      <Show when={echec()}>
        <p role="alert">{t("adminIntegrationsFailed")}</p>
      </Show>
    </fieldset>
  );
}
