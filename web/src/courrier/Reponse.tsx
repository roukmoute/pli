import { Loading, lazy, onSettled, Show } from "solid-js";
import { Bouton } from "../components/Bouton";
import { t } from "../i18n";
import type { Redaction } from "../sync/redaction";
import { creerFermeture } from "./Fermeture";
import styles from "./redaction.module.css";
import { ecouterEnregistrement, libelleSuivi } from "./suivi";

const Editeur = lazy(() => import("./Editeur"));

/**
 * Réponse rapide, sous la lettre à laquelle elle répond. Elle partage son brouillon
 * avec la rédaction complète, qui permet de revoir les destinataires et l’objet.
 */
export function ReponseRapide(props: {
  redaction: Redaction;
  /** Ouvre le même brouillon dans la rédaction complète. */
  agrandir: () => void;
  /** Appelé une fois la réponse fermée. */
  fermee: () => void;
}) {
  const redaction = props.redaction;
  const fermeture = creerFermeture(redaction, () => props.fermee());
  const pour = () => {
    const { to, cc } = redaction.contenu().destinataires;
    return (
      [...to, ...cc]
        .map((contact) => contact.name || contact.address)
        .join(", ") || t("noRecipientYet")
    );
  };
  onSettled(() => ecouterEnregistrement(() => void redaction.enregistrer()));
  const pret = () => redaction.etat() === "pret";
  return (
    <section class={styles.reponse} aria-label={t("quickReply")}>
      <Show
        when={pret()}
        fallback={
          <Show
            when={redaction.etat() === "chargement"}
            fallback={
              <p role="alert">
                {t("replyUnavailable")}{" "}
                <button type="button" onClick={() => redaction.recharger()}>
                  {t("retry")}
                </button>
              </p>
            }
          >
            <p role="status">{t("replyLoading")}</p>
          </Show>
        }
      >
        <p class={styles.adresses}>
          {t("replyTo")} {pour()}
        </p>
        <Loading fallback={<p role="status">{t("editorLoading")}</p>}>
          <Editeur
            focus
            initial={redaction.contenu().html}
            changer={(html, texte) => redaction.modifier({ html, texte })}
          />
        </Loading>
      </Show>
      <div class={styles.pied}>
        <Show when={pret()}>
          <Bouton onClick={() => void redaction.enregistrer()}>
            {t("save")}
          </Bouton>
          <p role="status">{libelleSuivi(redaction.suivi())}</p>
          <button
            type="button"
            class={styles.fermer}
            onClick={() => props.agrandir()}
          >
            {t("fullCompose")}
          </button>
        </Show>
        <button
          type="button"
          class={styles.fermer}
          onClick={() => fermeture.fermer()}
        >
          {t("closeDialog")}
        </button>
      </div>
      <fermeture.Questions />
    </section>
  );
}
