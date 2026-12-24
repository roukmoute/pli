import { useNavigate } from "@solidjs/router";
import { createEffect, createSignal, onSettled, Show } from "solid-js";
import { t } from "../i18n";
import { formateur } from "../i18n/dates";
import type { Courrier } from "../sync";
import type { OptionsEnvoi } from "../sync/envoi";
import { filsDe, fusionnerFils } from "../sync/fenetre";
import type { ReglagesRedaction } from "../sync/identites";
import type { Entete } from "../sync/lecture";
import { cheminVue } from "../sync/piles";
import type { Redaction } from "../sync/redaction";
import styles from "./alasuite.module.css";
import cadre from "./courrier.module.css";
import { CommandeEnvoi } from "./Envoi";
import { objetDe } from "./Ligne";
import { Message } from "./Message";
import { ChampsReponse } from "./Reponse";
import composeur from "./redaction.module.css";
import { erreurEnregistrement } from "./suivi";

const PILE = "repondre_plus_tard";
/** Demande prise en file : le fil laisse sa place au suivant. */
const EN_FILE = ["en_attente", "tentative", "accepte", "classe"];
const date = formateur({
  dateStyle: "medium",
  timeStyle: "short",
});

interface FilEnAttente {
  id: string;
  objet: string;
}

/** Lettre à laquelle répondre et sa réponse. `null` : le fil n’a plus de lettre à lire. */
type Cible = { lettre: Entete; redaction: Redaction } | null;

/**
 * Réponse d’un fil de la série. Envoyer ne fait passer au suivant qu’une fois la demande
 * en file : un refus, une panne ou un objet vide garde le fil à l’écran. Ignorer ou
 * quitter garde un brouillon commencé et retire une réponse restée intacte.
 */
function ReponseALaSuite(props: {
  redaction: Redaction;
  identite: string;
  reglages: ReglagesRedaction;
  suivant: () => void;
  quitter: () => void;
}) {
  const reponse = props.redaction;
  const [demandee, demander] = createSignal(false);
  const [refus, refuser] = createSignal(false);
  createEffect(
    () => demandee() && EN_FILE.includes(reponse.envoi.etat()),
    (enFile) => {
      if (enFile) props.suivant();
    },
  );
  function envoyer(options: OptionsEnvoi = {}) {
    demander(true);
    return reponse.envoi.envoyer({ ...options, sortirDeLaPile: true });
  }
  async function laisser(ensuite: () => void) {
    refuser(false);
    if (!reponse.aSauver()) {
      reponse.fermer();
      return ensuite();
    }
    if (await reponse.conserver()) ensuite();
    else refuser(true);
  }
  return (
    <section class={composeur.reponse} aria-label={t("replyInOrderAnswer")}>
      <ChampsReponse
        redaction={reponse}
        identite={props.identite}
        reglages={props.reglages}
        envoyer={() => void envoyer()}
      />
      <div class={composeur.pied}>
        <Show when={reponse.etat() === "pret" && !reponse.envoi.verrouille()}>
          <CommandeEnvoi
            envoi={reponse.envoi}
            libelle="sendAndNext"
            envoyer={envoyer}
          />
        </Show>
        <Show when={erreurEnregistrement(reponse.suivi())}>
          {(message) => <p role="alert">{message()}</p>}
        </Show>
        <Show when={refus()}>
          <p role="alert">{t("replyInOrderKeepError")}</p>
        </Show>
        <button type="button" onClick={() => void laisser(props.suivant)}>
          {t("skipThread")}
        </button>
        <button type="button" onClick={() => void laisser(props.quitter)}>
          {t("quitReplyInOrder")}
        </button>
      </div>
    </section>
  );
}

/**
 * Un fil de la série : sa lettre la plus récente, ou celle dont la réponse est déjà
 * commencée, puis cette réponse. Chaque fil a son propre brouillon.
 */
function FilALaSuite(props: {
  courrier: Courrier;
  identite: string;
  fil: FilEnAttente;
  suivant: () => void;
  quitter: () => void;
}) {
  const { lectures, redactions } = props.courrier;
  const entree = lectures.fil(props.fil.id);
  const [lu, terminer] = createSignal(false);
  const [cible, choisir] = createSignal<Cible>();
  onSettled(() => {
    const oublier = lectures.consulter(props.fil.id);
    void entree.charger().finally(() => terminer(true));
    return oublier;
  });
  // Une copie gardée, sur l’appareil ou d’une visite précédente, peut ignorer un
  // brouillon récent : la lettre se choisit après la lecture du fil, et une seule fois.
  createEffect(
    () => {
      const e = entree.etat();
      return e.statut === "pret" && lu() ? e.valeur : undefined;
    },
    (lettres) => {
      if (!lettres || cible() !== undefined) return;
      const locales = redactions.reponsesLocales();
      const brouillon = (m: Entete) =>
        locales.get(m.id)?.reply ?? m.brouillons?.reply;
      const visibles = lettres.filter((m) => !m.dossier_corbeille);
      const lettre = visibles.filter(brouillon).at(-1) ?? visibles.at(-1);
      if (!lettre) {
        choisir(null);
        return;
      }
      const id = brouillon(lettre);
      choisir({
        lettre,
        redaction: id
          ? redactions.ouvrir(id)
          : redactions.repondre(lettre.id, "reply"),
      });
    },
  );
  const indisponible = () =>
    cible() === null || entree.etat().statut === "erreur";
  return (
    <article class={styles.fil} aria-labelledby="fil-a-la-suite">
      <h2 id="fil-a-la-suite">{props.fil.objet}</h2>
      <Show
        when={cible()}
        fallback={
          <div class={styles.commandes}>
            <Show
              when={indisponible()}
              fallback={<p role="status">{t("threadLoading")}</p>}
            >
              <p role="alert">{t("threadUnavailable")}</p>
            </Show>
            <button type="button" onClick={() => props.suivant()}>
              {t("skipThread")}
            </button>
            <button type="button" onClick={() => props.quitter()}>
              {t("quitReplyInOrder")}
            </button>
          </div>
        }
      >
        {(choisie) => (
          <>
            <header class={styles.lettre}>
              <strong>
                {choisie().lettre.nom ||
                  choisie().lettre.adresse ||
                  t("unknownSender")}
              </strong>
              <time
                datetime={new Date(choisie().lettre.date * 1000).toISOString()}
              >
                {date().format(choisie().lettre.date * 1000)}
              </time>
            </header>
            <Message
              message={choisie().lettre}
              fil={props.fil.id}
              cache={lectures}
            />
            <ReponseALaSuite
              redaction={choisie().redaction}
              identite={props.identite}
              reglages={props.courrier.reglages}
              suivant={props.suivant}
              quitter={props.quitter}
            />
          </>
        )}
      </Show>
    </article>
  );
}

/**
 * « Répondre à la suite » : les fils de la pile « Répondre plus tard », un par un. La
 * série se fige à l’entrée : un fil qui quitte la pile, sa réponse acceptée, garde sa
 * place et son rang.
 */
export default function EcranALaSuite(props: {
  courrier: Courrier;
  /** Adresse qui signe les réponses. */
  identite: string;
}) {
  const naviguer = useNavigate();
  const pile = props.courrier.obtenirVue(PILE);
  const [lue, terminer] = createSignal(false);
  const [serie, figer] = createSignal<readonly FilEnAttente[]>();
  const [rang, placer] = createSignal(0);
  onSettled(() => {
    void pile.charger().finally(() => terminer(true));
  });
  // Toute la pile, pages suivantes comprises, sauf si l’une d’elles reste indisponible.
  createEffect(
    () => {
      const e = pile.etat();
      if (e.statut !== "pret" || !lue()) return;
      return {
        page: e.valeur,
        complete: !e.valeur.curseur_suivant || pile.suite.echec(),
      };
    },
    (lecture) => {
      if (!lecture || serie()) return;
      if (!lecture.complete) return void pile.suite.charger();
      figer(
        fusionnerFils(filsDe(lecture.page)).map((fil) => ({
          id: fil.id,
          objet: objetDe(fil),
        })),
      );
    },
  );
  const courant = () => serie()?.[rang()];
  const annonce = () => {
    const fils = serie();
    if (!fils) return "";
    if (!fils.length) return t("replyInOrderEmpty");
    if (!courant()) return t("replyInOrderDone");
    return `${rang() + 1} ${t("replyInOrderOutOf")} ${fils.length}`;
  };
  const quitter = () => naviguer(cheminVue(PILE));
  return (
    <section class={styles.suite} aria-labelledby="titre-a-la-suite">
      <header class={styles.entete}>
        <h1 id="titre-a-la-suite" class={cadre.titreSuite}>
          {t("replyInOrder")}
        </h1>
        <p>{t("replyInOrderIntro")}</p>
      </header>
      <p
        class={styles.position}
        role="status"
        aria-labelledby="titre-a-la-suite"
      >
        {annonce()}
      </p>
      <Show
        when={serie()}
        fallback={
          <Show
            when={pile.etat().statut === "erreur"}
            fallback={<p role="status">{t("replyInOrderLoading")}</p>}
          >
            <p role="alert">
              {t("replyInOrderUnavailable")}{" "}
              <button type="button" onClick={() => void pile.charger()}>
                {t("retry")}
              </button>
            </p>
          </Show>
        }
      >
        <Show
          when={courant()}
          keyed
          fallback={<a href={cheminVue(PILE)}>{t("backToStack")}</a>}
        >
          {(fil) => (
            <FilALaSuite
              courrier={props.courrier}
              identite={props.identite}
              fil={fil}
              suivant={() => placer((r) => r + 1)}
              quitter={quitter}
            />
          )}
        </Show>
      </Show>
    </section>
  );
}
