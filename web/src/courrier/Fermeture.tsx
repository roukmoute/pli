import { createSignal, Show } from "solid-js";
import { t } from "../i18n";
import type { Redaction } from "../sync/redaction";
import { Dialogue } from "./Archives";

/**
 * Fermeture et suppression d’une rédaction. Fermer propose de conserver ou
 * d’abandonner les modifications non enregistrées. Supprimer demande confirmation.
 * `quitter` est appelé une fois la rédaction fermée.
 */
export function creerFermeture(redaction: Redaction, quitter: () => void) {
  const [question, demander] = createSignal<"fermeture" | "suppression">();
  const [echec, signaler] = createSignal(false);
  function partir() {
    redaction.fermer();
    quitter();
  }
  async function conserver() {
    demander(undefined);
    await redaction.enregistrer();
    if (!redaction.aSauver()) partir();
  }
  async function supprimer() {
    demander(undefined);
    try {
      await redaction.supprimer();
    } catch {
      signaler(true);
      return;
    }
    quitter();
  }
  return {
    fermer: () => (redaction.aSauver() ? demander("fermeture") : partir()),
    supprimer: () => demander("suppression"),
    Questions: () => (
      <>
        <Show when={echec()}>
          <p role="alert">{t("deleteDraftError")}</p>
        </Show>
        <Show when={question() === "fermeture"}>
          <Dialogue
            titre={t("keepDraftTitle")}
            renoncer={() => demander(undefined)}
            fermeture={t("continueWriting")}
          >
            <ul>
              <li>
                <button type="button" onClick={() => void conserver()}>
                  {t("keepDraft")}
                </button>
              </li>
              <li>
                <button type="button" onClick={partir}>
                  {t("discardChanges")}
                </button>
              </li>
            </ul>
          </Dialogue>
        </Show>
        <Show when={question() === "suppression"}>
          <Dialogue
            titre={t("deleteDraftTitle")}
            renoncer={() => demander(undefined)}
            prudent
          >
            <p>{t("deleteDraftHelp")}</p>
            <ul>
              <li>
                <button type="button" onClick={() => void supprimer()}>
                  {t("delete")}
                </button>
              </li>
            </ul>
          </Dialogue>
        </Show>
      </>
    ),
  };
}
