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
import { type ComptesLies, lireComptes } from "../sync/session";
import styles from "./absence.module.css";
import layout from "./courrier.module.css";
import vue from "./repondeur.module.css";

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
 * L’état d’une fonction : l’état relu, le refus de la dernière
 * opération, une panne du service et l’opération en cours.
 */
function creerFonction<E>(lire: () => Promise<Issue<E>>) {
  const [etat, garder] = createSignal<E>();
  const [refus, signaler] = createSignal<Refus | null>(null);
  const [panne, tomber] = createSignal(false);
  const [occupe, occuper] = createSignal(false);
  /** L’opération, puis l’état relu. */
  async function executer(operation: () => Promise<Issue<E>>) {
    occuper(true);
    try {
      const issue = await operation();
      garder(() => issue.etat);
      signaler(issue.refus);
      tomber(false);
      return !issue.refus;
    } catch {
      tomber(true);
      return false;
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

type Boite = ComptesLies["boites"][number];

function valeurInitiale(): ReponseAbsence {
  return {
    message: t("autoReplyDefault"),
    active: false,
    nouveaux: false,
    debut: null,
    fin: null,
  };
}

function Edition(props: {
  reponse: ReponseAbsence;
  fuseau: string;
  choisir: (zone: string) => void;
  occupe: boolean;
  annuler: () => void;
  enregistrer: (reglage: ReponseAbsence) => void;
}) {
  const [alerte, signaler] = createSignal<CleLibelle>();
  const liste = createUniqueId();
  // Le fuseau initial du compte (UTC notamment) peut manquer à la liste du navigateur.
  const zones = [...new Set([...fuseaux(), props.fuseau])];
  function enregistrer(formulaire: HTMLFormElement) {
    const champs = new FormData(formulaire);
    const message = String(champs.get("message")).trim();
    if (!message) return signaler("autoReplyEmpty");
    const debut = borneSaisie(champs, "debut", props.fuseau);
    const fin = borneSaisie(champs, "fin", props.fuseau);
    if (debut !== null && fin !== null && fin <= debut)
      return signaler("autoReplyEndBeforeStart");
    props.enregistrer({ ...props.reponse, message, debut, fin });
  }
  return (
    <form
      class={styles.formulaire}
      aria-label={t("autoReplyEdit")}
      onInput={() => signaler(undefined)}
      onSubmit={(e) => {
        e.preventDefault();
        enregistrer(e.currentTarget);
      }}
    >
      <textarea
        aria-label={t("autoReplyMessage")}
        name="message"
        rows={7}
        maxlength={65_536}
        required
        value={props.reponse.message}
        disabled={props.occupe}
      />
      <details
        class={vue.dates}
        open={props.reponse.debut !== null || props.reponse.fin !== null}
      >
        <summary>{t("autoReplyPeriod")}</summary>
        <Borne
          nom="debut"
          legende="autoReplyStart"
          instant={props.reponse.debut}
          fuseau={props.fuseau}
        />
        <Borne
          nom="fin"
          legende="autoReplyEnd"
          instant={props.reponse.fin}
          fuseau={props.fuseau}
        />
        <label for={liste}>{t("autoReplyTimeZone")}</label>
        <select
          id={liste}
          onChange={(e) => props.choisir(e.currentTarget.value)}
        >
          <For each={zones}>
            {(nom) => (
              <option value={nom} selected={nom === props.fuseau}>
                {nom}
              </option>
            )}
          </For>
        </select>
        <p class={styles.note}>{t("autoReplyZoneNote")}</p>
      </details>
      <Show when={alerte()}>{(cle) => <p role="alert">{t(cle())}</p>}</Show>
      <div class={vue.commandes}>
        <button class={vue.sauver} type="submit" disabled={props.occupe}>
          {t("autoReplySave")}
        </button>
        <button
          class={vue.annuler}
          type="button"
          disabled={props.occupe}
          onClick={props.annuler}
        >
          {t("cancel")}
        </button>
      </div>
    </form>
  );
}

function CarteReponse(props: {
  acces: AccesAbsence;
  boite: Boite;
  actualiser: () => void;
}) {
  const id = props.boite.id;
  const titre = createUniqueId();
  const lire = () => props.acces.lire(id);
  const fonction = creerFonction<EtatAbsence>(lire);
  const [choix, indiquer] = createSignal<boolean>();
  const [edition, modifier] = createSignal(false);
  const [fuseau, choisir] = createSignal(affichage().fuseau ?? fuseauLocal());
  const valeur = () => fonction.etat()?.reponse ?? valeurInitiale();
  async function appliquer(operation: () => Promise<Issue<EtatAbsence>>) {
    if (await fonction.executer(operation)) {
      modifier(false);
      props.actualiser();
    }
    indiquer(undefined);
  }
  function enregistrer(reglage: ReponseAbsence) {
    void appliquer(() => props.acces.repondre(reglage, id));
  }
  function basculer() {
    if (valeur().active) void appliquer(() => props.acces.arreter(id));
    else enregistrer({ ...valeur(), active: true });
  }
  return (
    <section aria-labelledby={titre} class={vue.carte}>
      <header>
        <h2 id={titre}>{props.boite.adresse}</h2>
        <Show when={fonction.etat()}>
          <button
            type="button"
            role="switch"
            aria-checked={valeur().active ? "true" : "false"}
            aria-label={`${t("absenceTitle")} · ${props.boite.adresse}`}
            class={vue.interrupteur}
            disabled={fonction.occupe() || edition()}
            onClick={basculer}
          >
            {t(valeur().active ? "autoReplyOn" : "autoReplyOff")}
          </button>
        </Show>
      </header>
      <Show when={fonction.panne() || fonction.refus()}>
        <p role="alert">
          {t("absenceUnavailable")}{" "}
          <Show when={!fonction.etat()}>
            <button type="button" onClick={() => void fonction.executer(lire)}>
              {t("autoReplyRetry")}
            </button>
          </Show>
        </p>
      </Show>
      <Show
        when={fonction.etat()}
        fallback={
          <Show when={!fonction.panne()}>
            <p role="status">{t("absenceLoading")}</p>
          </Show>
        }
      >
        <Show
          when={edition()}
          fallback={
            <>
              <p class={vue.apercu}>{valeur().message}</p>
              <Show when={valeur().debut !== null || valeur().fin !== null}>
                <p class={styles.note}>
                  {periode(valeur(), fuseau())} ({t("autoReplyHourOf")}{" "}
                  {fuseau()})
                </p>
              </Show>
              <button
                type="button"
                disabled={fonction.occupe()}
                onClick={() => modifier(true)}
              >
                {t("autoReplyEdit")}
              </button>
            </>
          }
        >
          <Edition
            reponse={valeur()}
            fuseau={fuseau()}
            choisir={choisir}
            occupe={fonction.occupe()}
            annuler={() => modifier(false)}
            enregistrer={enregistrer}
          />
        </Show>
        <Show when={valeur().active}>
          <fieldset
            class={vue.destinataires}
            disabled={fonction.occupe() || edition()}
          >
            <legend>{t("autoReplyAudience")}</legend>
            <For each={[false, true]}>
              {(nouveaux) => (
                <label>
                  <input
                    type="radio"
                    name={titre}
                    checked={(choix() ?? valeur().nouveaux) === nouveaux}
                    onChange={() => {
                      indiquer(nouveaux);
                      enregistrer({ ...valeur(), nouveaux });
                    }}
                  />
                  {t(nouveaux ? "autoReplyNew" : "autoReplyKnown")}
                </label>
              )}
            </For>
          </fieldset>
        </Show>
      </Show>
    </section>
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

export default function EcranAbsence(props: {
  absence?: AccesAbsence;
  redirection?: AccesRedirection;
  comptes?: typeof lireComptes;
  actualiser?: () => void;
}) {
  const [boites, afficher] = createSignal<Boite[] | null>();
  const [transfert, ouvrir] = createSignal(false);
  async function charger() {
    afficher(undefined);
    try {
      const comptes = await (props.comptes ?? lireComptes)();
      afficher(comptes.boites);
    } catch {
      afficher(null);
    }
  }
  onSettled(() => {
    void charger();
  });
  return (
    <main class={`${layout.defilement} ${vue.fond}`}>
      <div class={vue.page}>
        <header class={vue.tete}>
          <a href="/compte">← {t("accountTitle")}</a>
          <h1>{t("absenceTitle")}</h1>
          <p>{t("absenceIntro")}</p>
        </header>
        <Show when={boites() === null}>
          <p role="alert">
            {t("absenceUnavailable")}{" "}
            <button type="button" onClick={() => void charger()}>
              {t("autoReplyRetry")}
            </button>
          </p>
        </Show>
        <For each={boites()}>
          {(boite) => (
            <CarteReponse
              boite={boite}
              acces={props.absence ?? absence}
              actualiser={() => props.actualiser?.()}
            />
          )}
        </For>
        <dl class={vue.aide}>
          <dt>{t("autoReplyFrequency")}</dt>
          <dd>{t("autoReplyFrequencyText")}</dd>
          <dt>{t("autoReplyWho")}</dt>
          <dd>{t("autoReplyWhoText")}</dd>
          <dt>{t("autoReplyWhen")}</dt>
          <dd>{t("autoReplyWhenText")}</dd>
        </dl>
        <details
          class={vue.transfert}
          onToggle={(e) => ouvrir(e.currentTarget.open)}
        >
          <summary>{t("forwardingTitle")}</summary>
          <Show when={transfert()}>
            <SectionRedirection acces={props.redirection ?? redirection} />
          </Show>
        </details>
      </div>
    </main>
  );
}
