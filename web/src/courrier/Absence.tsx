import type { JSX } from "@solidjs/web";
import { createSignal, createUniqueId, For, onSettled, Show } from "solid-js";
import { type CleLibelle, t } from "../i18n";
import { affichage, formateur } from "../i18n/dates";
import {
  type AccesAbsence,
  type AccesRedirection,
  absence,
  type Destinations,
  type EtatAbsence,
  type EtatRedirection,
  type Issue,
  type Refus,
  type ReponseAbsence,
  redirection,
} from "../sync/absence";
import { fuseauLocal, fuseaux, instantDe, muraleDe } from "../sync/fuseaux";
import styles from "./absence.module.css";
import layout from "./courrier.module.css";

/** Réglages d’Infomaniak Mail, où l’utilisateur fait lui-même ce réglage. */
export const REGLAGES_INFOMANIAK = "https://mail.infomaniak.com";

const EXPLICATIONS: Record<string, CleLibelle> = {
  acces_absent: "absenceNoAccess",
  jeton_refuse: "absenceTokenRefused",
  introuvable: "absenceNotFound",
  reglage_refuse: "absenceRefused",
  cadence_depassee: "absenceRateLimited",
  hebergeur_indisponible: "absenceHostDown",
};

/** Refus que l’utilisateur contourne en réglant lui-même la fonction chez Infomaniak. */
const CHEZ_L_HEBERGEUR = new Set(["acces_absent", "jeton_refuse"]);

/** Ce que l’écran explique d’un refus : son propre texte, sinon celui du serveur. */
export function explication(refus: Refus, droit: CleLibelle) {
  if (refus.code === "droit_manquant") return t(droit);
  const cle = EXPLICATIONS[refus.code];
  return cle ? t(cle) : refus.message;
}

/** Les adresses d’une saisie, séparées par des virgules, des points-virgules ou des blancs. */
export function adressesSaisies(saisie: string) {
  return saisie.split(/[\s,;]+/u).filter(Boolean);
}

/**
 * L’état d’une fonction réglée chez l’hébergeur : l’état relu, le refus de la dernière
 * opération, une panne du service et l’opération en cours.
 */
function creerFonction<E>(lire: () => Promise<Issue<E>>) {
  const [etat, garder] = createSignal<E>();
  const [refus, signaler] = createSignal<Refus | null>(null);
  const [panne, tomber] = createSignal(false);
  const [occupe, occuper] = createSignal(false);
  /** L’opération, puis l’état relu ; `reussite` ne suit qu’une opération accordée. */
  async function executer(
    operation: () => Promise<Issue<E>>,
    reussite?: () => void,
  ) {
    occuper(true);
    try {
      const issue = await operation();
      garder(() => issue.etat);
      signaler(issue.refus);
      tomber(false);
      if (!issue.refus) reussite?.();
    } catch {
      tomber(true);
    } finally {
      occuper(false);
    }
  }
  onSettled(() => {
    void executer(lire);
  });
  return { etat, refus, panne, occupe, executer };
}

/** Confier un jeton à Pli, ou faire le réglage soi-même chez Infomaniak. */
function Issues() {
  return (
    <p class={styles.issues}>
      <a href="/regles">{t("absenceGiveAccess")}</a>
      <a href={REGLAGES_INFOMANIAK} target="_blank" rel="noopener">
        {t("absenceAtProvider")}
      </a>
    </p>
  );
}

/** Une section de l’écran : son titre, ses refus, puis son contenu une fois l’état lu. */
function Section<E extends { acces: boolean; relu: boolean }>(props: {
  titre: CleLibelle;
  droit: CleLibelle;
  fonction: ReturnType<typeof creerFonction<E>>;
  children: (etat: E) => JSX.Element;
}) {
  const titre = createUniqueId();
  return (
    <section class={styles.fonction} aria-labelledby={titre}>
      <h2 id={titre}>{t(props.titre)}</h2>
      <Show when={props.fonction.refus()}>
        {(refus) => (
          <div role="alert" class={styles.refus}>
            <p>{explication(refus(), props.droit)}</p>
            <Show when={CHEZ_L_HEBERGEUR.has(refus().code)}>
              <Issues />
            </Show>
          </div>
        )}
      </Show>
      <Show when={props.fonction.panne()}>
        <p role="alert">{t("absenceUnavailable")}</p>
      </Show>
      <Show
        when={props.fonction.etat()}
        fallback={
          <Show when={!props.fonction.panne()}>
            <p role="status">{t("absenceLoading")}</p>
          </Show>
        }
      >
        {(etat) => (
          <Show
            when={etat().acces}
            fallback={
              <div class={styles.refus}>
                <p>{t("absenceNoAccess")}</p>
                <Issues />
              </div>
            }
          >
            <Show when={etat().relu} fallback={<p>{t("absenceUnread")}</p>}>
              {props.children(etat())}
            </Show>
          </Show>
        )}
      </Show>
    </section>
  );
}

/** Le moment d’une borne, écrit dans le fuseau choisi. */
function moment(instant: number, fuseau: string) {
  return formateur({
    dateStyle: "long",
    timeStyle: "short",
    timeZone: fuseau,
  })().format(new Date(instant * 1000));
}

function periode(reponse: ReponseAbsence, fuseau: string) {
  const { debut, fin } = reponse;
  if (debut !== null && fin !== null)
    return `${t("autoReplyFrom")} ${moment(debut, fuseau)} ${t("autoReplyTo")} ${moment(fin, fuseau)}`;
  if (debut !== null) return `${t("autoReplySince")} ${moment(debut, fuseau)}`;
  if (fin !== null) return `${t("autoReplyUntil")} ${moment(fin, fuseau)}`;
  return t("autoReplyAlways");
}

/** Une borne de la période : sa date et son heure murales dans le fuseau, ou rien. */
function Borne(props: {
  nom: string;
  legende: CleLibelle;
  instant: number | null;
  fuseau: string;
}) {
  const murale = () =>
    props.instant === null ? undefined : muraleDe(props.instant, props.fuseau);
  return (
    <fieldset class={styles.borne}>
      <legend>{t(props.legende)}</legend>
      <label>
        {t("autoReplyDate")}
        <input
          name={`${props.nom}-date`}
          type="date"
          value={murale()?.date ?? ""}
        />
      </label>
      <label>
        {t("autoReplyTime")}
        <input
          name={`${props.nom}-heure`}
          type="time"
          value={murale()?.heure ?? ""}
        />
      </label>
    </fieldset>
  );
}

/** L’instant d’une borne saisie ; sans heure, elle part de minuit. */
function borneSaisie(champs: FormData, nom: string, fuseau: string) {
  const date = String(champs.get(`${nom}-date`) ?? "");
  if (!date) return null;
  const heure = String(champs.get(`${nom}-heure`) ?? "") || "00:00";
  return instantDe(date, heure, fuseau);
}

function ReponseAbsenceActive(props: {
  reponse: ReponseAbsence;
  fuseau: string;
  occupe: boolean;
  arreter: () => void;
}) {
  return (
    <div class={styles.actif}>
      <p>
        {t("autoReplyActive")} <strong>{props.reponse.nom}</strong>
      </p>
      <p class={styles.message}>{props.reponse.message}</p>
      <p>
        {periode(props.reponse, props.fuseau)}
        <Show when={props.reponse.debut !== null || props.reponse.fin !== null}>
          {` (${t("autoReplyHourOf")} ${props.fuseau})`}
        </Show>
      </p>
      <button type="button" disabled={props.occupe} onClick={props.arreter}>
        {t("autoReplyStop")}
      </button>
    </div>
  );
}

function SectionReponse(props: { acces: AccesAbsence }) {
  const fonction = creerFonction<EtatAbsence>(props.acces.lire);
  const [fuseau, choisirFuseau] = createSignal(
    affichage().fuseau ?? fuseauLocal(),
  );
  const [inversee, signalerInversion] = createSignal(false);
  const liste = createUniqueId();
  function enregistrer(formulaire: HTMLFormElement) {
    const champs = new FormData(formulaire);
    const debut = borneSaisie(champs, "debut", fuseau());
    const fin = borneSaisie(champs, "fin", fuseau());
    if (debut !== null && fin !== null && fin <= debut)
      return signalerInversion(true);
    const message = String(champs.get("message") ?? "");
    void fonction.executer(() => props.acces.repondre(message, debut, fin));
  }
  return (
    <Section
      titre="autoReplyTitle"
      droit="autoReplyRightMissing"
      fonction={fonction}
    >
      {(etat) => (
        <>
          <Show when={etat.reponse} fallback={<p>{t("autoReplyNone")}</p>}>
            {(reponse) => (
              <ReponseAbsenceActive
                reponse={reponse()}
                fuseau={fuseau()}
                occupe={fonction.occupe()}
                arreter={() => void fonction.executer(props.acces.arreter)}
              />
            )}
          </Show>
          <form
            class={styles.formulaire}
            aria-label={t("autoReplyTitle")}
            onInput={() => signalerInversion(false)}
            onSubmit={(e) => {
              e.preventDefault();
              enregistrer(e.currentTarget);
            }}
          >
            <label>
              {t("autoReplyMessage")}
              <textarea
                name="message"
                required
                maxlength={65_536}
                rows={5}
                value={etat.reponse?.message ?? ""}
              />
            </label>
            <fieldset>
              <legend>{t("autoReplyPeriod")}</legend>
              <Borne
                nom="debut"
                legende="autoReplyStart"
                instant={etat.reponse?.debut ?? null}
                fuseau={fuseau()}
              />
              <Borne
                nom="fin"
                legende="autoReplyEnd"
                instant={etat.reponse?.fin ?? null}
                fuseau={fuseau()}
              />
              <div>
                <label for={liste}>{t("autoReplyTimeZone")}</label>
                <select
                  id={liste}
                  onChange={(e) => choisirFuseau(e.currentTarget.value)}
                >
                  <For each={fuseaux()}>
                    {(nom) => (
                      <option value={nom} selected={nom === fuseau()}>
                        {nom}
                      </option>
                    )}
                  </For>
                </select>
              </div>
              <p class={styles.note}>{t("autoReplyZoneNote")}</p>
            </fieldset>
            <Show when={inversee()}>
              <p role="alert">{t("autoReplyEndBeforeStart")}</p>
            </Show>
            <button type="submit" disabled={fonction.occupe()}>
              {t(etat.reponse ? "autoReplyUpdate" : "autoReplyEnable")}
            </button>
          </form>
        </>
      )}
    </Section>
  );
}

function RedirectionActive(props: {
  destinations: Destinations;
  occupe: boolean;
  arreter: () => void;
}) {
  return (
    <div class={styles.actif}>
      <p>{t("forwardingActive")}</p>
      <ul>
        <For each={props.destinations.adresses}>
          {(adresse) => <li>{adresse}</li>}
        </For>
      </ul>
      <p>
        {t(
          props.destinations.garder_copie
            ? "forwardingKeepsCopy"
            : "forwardingNoCopy",
        )}
      </p>
      <button type="button" disabled={props.occupe} onClick={props.arreter}>
        {t("forwardingStop")}
      </button>
    </div>
  );
}

function SectionRedirection(props: { acces: AccesRedirection }) {
  const fonction = creerFonction<EtatRedirection>(props.acces.lire);
  return (
    <Section
      titre="forwardingTitle"
      droit="forwardingRightMissing"
      fonction={fonction}
    >
      {(etat) => (
        <>
          <Show when={etat.redirection} fallback={<p>{t("forwardingNone")}</p>}>
            {(destinations) => (
              <RedirectionActive
                destinations={destinations()}
                occupe={fonction.occupe()}
                arreter={() => void fonction.executer(props.acces.arreter)}
              />
            )}
          </Show>
          <form
            class={styles.formulaire}
            aria-label={t("forwardingTitle")}
            onSubmit={(e) => {
              e.preventDefault();
              const champs = new FormData(e.currentTarget);
              const adresses = adressesSaisies(
                String(champs.get("adresses") ?? ""),
              );
              const garder = champs.get("copie") !== null;
              void fonction.executer(() =>
                props.acces.rediriger(adresses, garder),
              );
            }}
          >
            <label>
              {t("forwardingAddresses")}
              <input
                name="adresses"
                type="text"
                inputmode="email"
                autocomplete="off"
                required
                value={etat.redirection?.adresses.join(", ") ?? ""}
              />
            </label>
            <label class={styles.case}>
              <input
                name="copie"
                type="checkbox"
                checked={etat.redirection?.garder_copie ?? true}
              />
              {t("forwardingKeepCopy")}
            </label>
            <button type="submit" disabled={fonction.occupe()}>
              {t("forwardingSave")}
            </button>
          </form>
        </>
      )}
    </Section>
  );
}

/**
 * Réponse d’absence et redirection du compte, réglées chez Infomaniak. Chaque fonction a
 * sa section, son état relu et ses refus : l’une peut échouer sans gêner l’autre.
 */
export default function EcranAbsence(props: {
  absence?: AccesAbsence;
  redirection?: AccesRedirection;
}) {
  return (
    <main class={layout.defilement}>
      <div class={layout.colonne}>
        <header class={layout.enteteListe}>
          <h1>{t("absenceTitle")}</h1>
        </header>
        <p>{t("absenceIntro")}</p>
        <SectionReponse acces={props.absence ?? absence} />
        <SectionRedirection acces={props.redirection ?? redirection} />
      </div>
    </main>
  );
}
