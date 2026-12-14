import type { JSX } from "@solidjs/web";
import { createSignal, For, onSettled, Show } from "solid-js";
import { Bouton } from "../components/Bouton";
import { type CleLibelle, t } from "../i18n";
import { formateur } from "../i18n/dates";
import {
  type Decision,
  type Depot,
  type EnvoiListe,
  recus,
  releve,
} from "../sync/envoi";
import layout from "./courrier.module.css";
import {
  DecisionsEnvoi,
  Echeance,
  motifRefus,
  ProchainEssai,
  ReponsesRelais,
} from "./Envoi";
import styles from "./redaction.module.css";

const ETATS: Record<Depot, CleLibelle> = {
  en_attente: "pending",
  tentative: "sendInProgress",
  accepte: "acceptedByServer",
  classe: "sendFiled",
  incertain: "deliveryUncertain",
  refuse: "sendRefusedShort",
  annule: "sendCancelledShort",
};

const moments = formateur({
  dateStyle: "medium",
  timeStyle: "short",
});

/** Tant qu’un envoi peut encore changer, la liste se relit à ce rythme. */
const SUIVI = 3000;

/** Un envoi pas encore pris en charge : programmé, différé ou repoussé. */
const enAttente = (envoi: EnvoiListe) => envoi.etat === "en_attente";

/** Échéance d’un envoi programmé qui n’est pas encore parti. */
function programme(envoi: EnvoiListe) {
  return enAttente(envoi) && envoi.echeance && envoi.fuseau
    ? { echeance: envoi.echeance, fuseau: envoi.fuseau }
    : undefined;
}

/** Un envoi, son état, la réponse du serveur à chaque destinataire et ses commandes. */
function LigneEnvoi(props: {
  envoi: EnvoiListe;
  decider: (decision: Decision) => void;
  children?: JSX.Element;
}) {
  const envoi = () => props.envoi;
  return (
    <li>
      <div class={styles.enteteEnvoi}>
        <strong>{envoi().objet || t("noSubject")}</strong>
        <span>
          {t(programme(envoi()) ? "scheduledShort" : ETATS[envoi().etat])}
        </span>
        <time datetime={new Date(envoi().date * 1000).toISOString()}>
          {moments().format(envoi().date * 1000)}
        </time>
      </div>
      <Show when={programme(envoi())}>
        {(p) => (
          <p>
            {t("sendScheduledFor")}{" "}
            <Echeance echeance={p().echeance} fuseau={p().fuseau} />
          </p>
        )}
      </Show>
      <Show when={envoi().etat === "refuse"}>
        <p>{motifRefus(envoi())}</p>
      </Show>
      <ProchainEssai recu={envoi()} />
      <Show
        when={envoi().destinataires?.length}
        fallback={<p class={styles.extrait}>{envoi().adresses.join(", ")}</p>}
      >
        <ReponsesRelais reponses={envoi().destinataires} />
      </Show>
      <Show when={envoi().etat === "incertain"}>
        <DecisionsEnvoi
          confirmer={() => props.decider("confirm")}
          renvoyer={() => props.decider("retry")}
        />
      </Show>
      {props.children}
    </li>
  );
}

/**
 * Derniers envois du compte, avec la réponse du serveur à chaque destinataire. Un envoi
 * en attente s’annule, ou se modifie : annulé, son brouillon se rouvre.
 */
export default function EcranEnvois(props: {
  acces?: Pick<typeof recus, "lister" | "decider" | "annuler">;
  rouvrir: (brouillon: string) => void;
}) {
  const acces = props.acces ?? recus;
  const [envois, garder] = createSignal<EnvoiListe[]>();
  const [panne, signaler] = createSignal(false);
  let minuterie: number | undefined;
  let actif = true;
  async function charger() {
    window.clearTimeout(minuterie);
    try {
      const liste = await acces.lister();
      if (!actif) return;
      garder(liste);
      signaler(false);
      if (liste.some(releve))
        minuterie = window.setTimeout(() => void charger(), SUIVI);
    } catch {
      if (actif) signaler(true);
    }
  }
  async function decider(id: string, decision: Decision) {
    try {
      await acces.decider(id, decision);
    } catch {
      /* La liste relue montre l’état réel de l’envoi. */
    }
    await charger();
  }
  /** Vrai si l’envoi est annulé. Trop tard ou en panne, la liste relue dit son état. */
  async function annuler(id: string) {
    let annule = false;
    try {
      annule = (await acces.annuler(id)).etat === "annule";
    } catch {
      /* La liste relue montre l’état réel de l’envoi. */
    }
    await charger();
    return annule;
  }
  async function modifier(envoi: EnvoiListe) {
    if (await annuler(envoi.id)) props.rouvrir(envoi.brouillon);
  }
  onSettled(() => {
    void charger();
    return () => {
      actif = false;
      window.clearTimeout(minuterie);
    };
  });
  return (
    <main class={layout.defilement}>
      <div class={layout.colonne}>
        <header class={layout.enteteListe}>
          <h1>{t("sends")}</h1>
        </header>
        <Show when={panne()}>
          <p role="alert">
            {t("sendsError")}{" "}
            <button type="button" onClick={() => void charger()}>
              {t("retry")}
            </button>
          </p>
        </Show>
        <Show
          when={envois()}
          fallback={
            <Show when={!panne()}>
              <p role="status">{t("sendsLoading")}</p>
            </Show>
          }
        >
          {(liste) => (
            <Show
              when={liste().length}
              fallback={<p class={layout.vide}>{t("noSends")}</p>}
            >
              <Show when={liste().filter(enAttente).length}>
                <h2 id="envois-en-attente">{t("pendingSends")}</h2>
                <ul class={styles.envois} aria-labelledby="envois-en-attente">
                  <For
                    each={liste().filter(enAttente)}
                    keyed={(envoi) => envoi.id}
                  >
                    {(envoi) => (
                      <LigneEnvoi
                        envoi={envoi()}
                        decider={(d) => void decider(envoi().id, d)}
                      >
                        <div class={styles.decisions}>
                          <Bouton onClick={() => void modifier(envoi())}>
                            {t("editSend")}
                          </Bouton>
                          <Bouton onClick={() => void annuler(envoi().id)}>
                            {t("cancelSend")}
                          </Bouton>
                        </div>
                      </LigneEnvoi>
                    )}
                  </For>
                </ul>
              </Show>
              <ul class={styles.envois} aria-label={t("sends")}>
                <For
                  each={liste().filter((envoi) => !enAttente(envoi))}
                  keyed={(envoi) => envoi.id}
                >
                  {(envoi) => (
                    <LigneEnvoi
                      envoi={envoi()}
                      decider={(d) => void decider(envoi().id, d)}
                    />
                  )}
                </For>
              </ul>
            </Show>
          )}
        </Show>
      </div>
    </main>
  );
}
