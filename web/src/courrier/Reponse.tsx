import { Loading, lazy, onSettled, Show } from "solid-js";
import { Bouton } from "../components/Bouton";
import { type CleLibelle, t } from "../i18n";
import { Icone, type NomIcone } from "../icons/Icone";
import type { Redaction } from "../sync/redaction";
import { type Curseur, releverCurseur } from "./curseur";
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
  /** Adresse qui signe la réponse. */
  identite: string;
  /** Ouvre le même brouillon dans la rédaction complète, sur le passage sélectionné. */
  agrandir: (curseur?: Curseur) => void;
  /** Appelé une fois la réponse fermée. */
  fermee: () => void;
}) {
  const redaction = props.redaction;
  let section!: HTMLElement;
  onSettled(() => redaction.envoi.reprendre());
  // La rédaction complète reprend le passage sélectionné dans le corps.
  function agrandir() {
    const corps = section.querySelector("[contenteditable]");
    props.agrandir(corps ? releverCurseur(corps) : undefined);
  }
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
    <section
      ref={section}
      class={styles.reponse}
      aria-label={t("quickReply")}
      data-reponse
    >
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
          <p class={styles.adresses}>
            {t("fromIdentity")} {props.identite}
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
          {/* Le clic garde le focus et la sélection dans le corps jusqu’au relevé. */}
          <button
            type="button"
            class={styles.fermer}
            onMouseDown={(e) => e.preventDefault()}
            onClick={agrandir}
          >
            {t("expandReply")}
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
