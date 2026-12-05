import { Match, Show, Switch } from "solid-js";
import { Bouton } from "../components/Bouton";
import { t } from "../i18n";
import type { Envoi } from "../sync/envoi";
import { Dialogue } from "./Archives";

/** Ces messages ne s’ouvrent qu’après la commande Envoyer. */
export function CommandeEnvoi(props: { envoi: Envoi }) {
  return (
    <>
      <Bouton onClick={() => void props.envoi.envoyer()}>{t("send")}</Bouton>
      <Show when={props.envoi.etat() === "erreur"}>
        <p role="alert">{props.envoi.erreur()}</p>
      </Show>
      <Show when={props.envoi.etat() === "refuse"}>
        <p role="alert">{t("sendRefused")}</p>
      </Show>
      <Show when={props.envoi.etat() === "objet"}>
        <Dialogue
          titre={t("sendEmptySubject")}
          renoncer={props.envoi.renoncer}
          fermeture={t("continueWriting")}
        >
          <ul>
            <li>
              <button
                type="button"
                onClick={() => void props.envoi.envoyer(true)}
              >
                {t("sendWithoutSubject")}
              </button>
            </li>
          </ul>
        </Dialogue>
      </Show>
    </>
  );
}

export function EtatEnvoi(props: { envoi: Envoi }) {
  return (
    <Switch fallback={<p role="status">{t("sendQueued")}</p>}>
      <Match
        when={
          props.envoi.etat() === "classe" || props.envoi.etat() === "accepte"
        }
      >
        <p role="status">{t("sendAccepted")}</p>
      </Match>
      <Match when={props.envoi.etat() === "incertain"}>
        <p role="alert">{t("sendUncertain")}</p>
      </Match>
      <Match when={props.envoi.etat() === "verification"}>
        <p role="status">{t("sendUnknown")}</p>
        <Bouton onClick={() => void props.envoi.verifier()}>
          {t("sendVerify")}
        </Bouton>
      </Match>
    </Switch>
  );
}
