import { createEffect, onSettled, Show } from "solid-js";
import { IndiceTouche } from "../clavier/barre-selection";
import { Bouton } from "../components/Bouton";
import { type CleLibelle, t } from "../i18n";
import { Icone, type NomIcone } from "../icons/Icone";
import type { ReglagesRedaction } from "../sync/identites";
import type { Redaction } from "../sync/redaction";
import { CorpsRedaction } from "./Corps";
import { type Curseur, releverCurseur } from "./curseur";
import { CommandeEnvoi, EtatEnvoi } from "./Envoi";
import { LigneExpediteur } from "./Expediteur";
import { creerFermeture } from "./Fermeture";
import lecture from "./lecture.module.css";
import styles from "./redaction.module.css";
import {
  ecouterEnregistrement,
  ecouterEnvoi,
  erreurEnregistrement,
} from "./suivi";

export function CommandeReponse(props: {
  libelle: CleLibelle;
  icone?: NomIcone;
  brouillon?: string;
  /** Touche qui vaut un clic, annoncée aux lecteurs d’écran. */
  touche?: string;
  ouvrir: () => void;
}) {
  return (
    <button
      type="button"
      aria-keyshortcuts={props.touche}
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
      <span class={props.icone ? lecture.libelleIcone : undefined}>
        {t(props.libelle)}
      </span>
      <Show when={props.brouillon}>
        <span class={lecture.brouillon}>{t("draft")}</span>
      </Show>
      <Show when={props.touche === "R"}>
        <IndiceTouche nom="repondre" />
      </Show>
    </button>
  );
}

/**
 * Destinataires, expéditeur et corps d’une réponse, puis l’état de son envoi une fois
 * la lettre soumise. Ctrl ou Cmd + Entrée appelle `envoyer` si le réglage de la boîte
 * le permet.
 */
export function ChampsReponse(props: {
  redaction: Redaction;
  /** Adresse de la boîte, tant que ses identités ne sont pas lues. */
  identite: string;
  /** Identités et préférences de rédaction de la boîte. */
  reglages: ReglagesRedaction;
  envoyer: () => void;
}) {
  const redaction = props.redaction;
  onSettled(() => redaction.envoi.reprendre());
  const pour = () => {
    const { to, cc } = redaction.contenu().destinataires;
    return (
      [...to, ...cc]
        .map((contact) => contact.name || contact.address)
        .join(", ") || t("noRecipientYet")
    );
  };
  onSettled(() => ecouterEnregistrement(() => void redaction.enregistrer()));
  onSettled(() => void props.reglages.assurer());
  createEffect(
    () => Boolean(props.reglages.preferences()?.raccourci_envoi),
    (actif) => {
      if (actif) return ecouterEnvoi(() => props.envoyer());
    },
  );
  return (
    <Show
      when={!redaction.envoi.verrouille()}
      fallback={<EtatEnvoi envoi={redaction.envoi} />}
    >
      <Show
        when={redaction.etat() === "pret"}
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
        <LigneExpediteur
          class={styles.adresses}
          redaction={redaction}
          identites={props.reglages.identites()}
          adresse={props.identite}
        />
        <Show when={redaction.edition()} keyed>
          {(_edition) => <CorpsRedaction redaction={redaction} focus />}
        </Show>
      </Show>
    </Show>
  );
}

/**
 * Réponse rapide, sous la lettre à laquelle elle répond. Elle partage son brouillon
 * avec la rédaction complète, qui permet de revoir les destinataires et l’objet.
 */
export function ReponseRapide(props: {
  redaction: Redaction;
  /** Adresse de la boîte, tant que ses identités ne sont pas lues. */
  identite: string;
  /** Identités et préférences de rédaction de la boîte. */
  reglages: ReglagesRedaction;
  /** Ouvre le même brouillon dans la rédaction complète, sur le passage sélectionné. */
  agrandir: (curseur?: Curseur) => void;
  /** Appelé une fois la réponse fermée. */
  fermee: () => void;
}) {
  const redaction = props.redaction;
  let section!: HTMLElement;
  // La rédaction complète reprend le passage sélectionné dans le corps.
  function agrandir() {
    const texte = section.querySelector("textarea");
    if (texte)
      return props.agrandir({
        debut: texte.selectionStart,
        fin: texte.selectionEnd,
      });
    const corps = section.querySelector("[contenteditable]");
    props.agrandir(corps ? releverCurseur(corps) : undefined);
  }
  const fermeture = creerFermeture(redaction, () => props.fermee());
  const pret = () => redaction.etat() === "pret";
  return (
    <section
      ref={section}
      class={styles.reponse}
      aria-label={t("quickReply")}
      data-reponse
    >
      <ChampsReponse
        redaction={redaction}
        identite={props.identite}
        reglages={props.reglages}
        envoyer={() => void redaction.envoi.envoyer()}
      />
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
