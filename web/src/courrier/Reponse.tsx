import { Loading, lazy, onSettled, Show } from "solid-js";
import { Bouton } from "../components/Bouton";
import { type CleLibelle, t } from "../i18n";
import { Icone, type NomIcone } from "../icons/Icone";
import type { Redaction } from "../sync/redaction";
import { CommandeEnvoi, EtatEnvoi } from "./Envoi";
import { creerFermeture } from "./Fermeture";
import lecture from "./lecture.module.css";
import styles from "./redaction.module.css";
import { ecouterEnregistrement, erreurEnregistrement } from "./suivi";

const Editeur = lazy(() => import("./Editeur"));

export function CommandeReponse(props: {
  libelle: CleLibelle;
  icone?: NomIcone;
  brouillon?: string;
  ouvrir: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={
        props.brouillon ? `${t(props.libelle)} ${t("draft")}` : t(props.libelle)
      }
      onClick={() => props.ouvrir()}
    >
      <Show when={props.icone}>
        {(icone) => (
          <span class={lecture.iconeReponse} aria-hidden="true">
            <Icone nom={icone()} libelle={t(props.libelle)} />
          </span>
        )}
      </Show>
      {t(props.libelle)}
      <Show when={props.brouillon}>
        <span class={lecture.brouillon}>{t("draft")}</span>
      </Show>
    </button>
  );
}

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
  onSettled(() => redaction.envoi.reprendre());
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
        when={!redaction.envoi.verrouille()}
        fallback={<EtatEnvoi envoi={redaction.envoi} />}
      >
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
          <Show when={redaction.edition()} keyed>
            {(_edition) => (
              <Loading fallback={<p role="status">{t("editorLoading")}</p>}>
                <Editeur
                  focus
                  initial={redaction.contenu().html}
                  changer={(html, texte) => redaction.modifier({ html, texte })}
                />
              </Loading>
            )}
          </Show>
        </Show>
      </Show>
      <div class={styles.pied}>
        <Show when={pret() && !redaction.envoi.verrouille()}>
          <CommandeEnvoi envoi={redaction.envoi} />
          <Bouton onClick={() => void redaction.enregistrer()}>
            {t("save")}
          </Bouton>
          <Show when={erreurEnregistrement(redaction.suivi())}>
            {(message) => <p role="alert">{message()}</p>}
          </Show>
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
