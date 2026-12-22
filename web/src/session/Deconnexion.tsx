import { createSignal, Show } from "solid-js";
import { Dialogue } from "../courrier/Archives";
import { t } from "../i18n";
import { Icone } from "../icons/Icone";
import compte from "./boites.module.css";

/**
 * Déconnexion. Une saisie qui n’est encore que sur cet appareil disparaîtrait avec
 * la session : Pli propose d’abord de l’enregistrer en ligne.
 */
export function Deconnexion(props: {
  libelle: string;
  fermer: (bouton: HTMLButtonElement) => Promise<void>;
  aEnregistrer: () => boolean;
  enregistrer: () => Promise<string | undefined>;
}) {
  const [question, poser] = createSignal<HTMLButtonElement>();
  const [obstacle, signaler] = createSignal<string>();
  const [occupe, occuper] = createSignal(false);
  function demander(bouton: HTMLButtonElement) {
    if (props.aEnregistrer()) {
      signaler(undefined);
      poser(bouton);
    } else void props.fermer(bouton);
  }
  function partir(bouton: HTMLButtonElement) {
    poser(undefined);
    void props.fermer(bouton);
  }
  async function enregistrerPuisPartir(bouton: HTMLButtonElement) {
    occuper(true);
    signaler(undefined);
    try {
      const raison = await props.enregistrer();
      if (raison) signaler(raison);
      else partir(bouton);
    } finally {
      occuper(false);
    }
  }
  return (
    <>
      <button
        class={compte.ligne}
        type="button"
        onClick={(e) => demander(e.currentTarget)}
      >
        <span aria-hidden="true">
          <Icone nom="deconnexion" libelle={props.libelle} />
        </span>
        {props.libelle}
      </button>
      <Show when={question()}>
        {(bouton) => (
          <Dialogue
            titre={t("logoutDraftTitle")}
            renoncer={() => poser(undefined)}
            fermeture={t("stayConnected")}
          >
            <p>{t("logoutDraftHelp")}</p>
            <Show when={obstacle()}>
              {(texte) => <p role="alert">{texte()}</p>}
            </Show>
            <ul>
              <li>
                <button
                  type="button"
                  disabled={occupe()}
                  onClick={() => void enregistrerPuisPartir(bouton())}
                >
                  {t("saveDraftAndLogout")}
                </button>
              </li>
              <li>
                <button
                  type="button"
                  disabled={occupe()}
                  onClick={() => partir(bouton())}
                >
                  {t("logoutWithoutDraft")}
                </button>
              </li>
            </ul>
          </Dialogue>
        )}
      </Show>
    </>
  );
}
