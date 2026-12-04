import { useLocation, useNavigate, useParams } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onSettled,
  Show,
} from "solid-js";
import { Avatar } from "../components/Avatar";
import { t } from "../i18n";
import type { Courrier, Vue } from "../sync";
import type { GenreReponse } from "../sync/brouillons-api";
import type { Entete, Lectures } from "../sync/lecture";
import { vueDuChemin } from "../sync/piles";
import type { Redaction } from "../sync/redaction";
import { avancer } from "../sync/serie";
import { CommandesDepart } from "./Commandes";
import layout from "./courrier.module.css";
import styles from "./lecture.module.css";
import { Message } from "./Message";
import { ActionsMessage } from "./Original";
import { CommandesPile } from "./Piles";
import { CommandeReponse, ReponseRapide } from "./Reponse";
import { cheminLettre } from "./suivi";

const date = new Intl.DateTimeFormat("fr", {
  dateStyle: "medium",
  timeStyle: "short",
});
// Gestes qui écrivent à partir de la lettre active du fil.
const reponses = [
  ["reply", "repondre", "reply"],
  ["replyAll", "repondre", "reply-all"],
  ["forward", "transferer", "forward"],
] as const;
function nom(m: Entete) {
  return m.nom || m.adresse || t("unknownSender");
}
function participants(messages: Entete[]) {
  const noms = new Map<string, string>();
  for (const m of messages) {
    if (m.adresse) noms.set(m.adresse, nom(m));
    for (const c of [
      ...(m.destinataires.to || []),
      ...(m.destinataires.cc || []),
    ])
      if (!noms.has(c.address)) noms.set(c.address, c.name || c.address);
  }
  return [...noms.values()].join(", ");
}
function Carte(props: {
  message: Entete;
  fil: string;
  active: boolean;
  cible?: string;
  transferer: () => void;
  brouillonTransfert?: string;
  cache: Lectures;
  /** Réponse rapide en cours pour cette lettre. */
  children?: JSX.Element;
}) {
  const lieu = useLocation<{ retour: string }>();
  let carte!: HTMLElement;
  const [choix, basculer] = createSignal<boolean>();
  const ouverte = () => choix() ?? props.active;
  const chemin = () => cheminLettre(props.fil, props.message.id);
  createEffect(
    () => props.cible,
    (cible) => {
      if (cible !== props.message.id) return;
      basculer(true);
      const zone = carte.closest("main");
      if (!zone) return;
      const bounds = zone.getBoundingClientRect();
      const position = carte.getBoundingClientRect();
      if (position.top < bounds.top || position.top >= bounds.bottom)
        zone.scrollTop += position.top - bounds.top;
    },
  );
  return (
    <article ref={carte} class={styles.carte}>
      <header>
        <button
          type="button"
          class={styles.auteur}
          aria-expanded={ouverte() ? "true" : "false"}
          onClick={() => basculer(!ouverte())}
        >
          <span aria-hidden="true">
            <Avatar nom={nom(props.message)} />
          </span>
          <strong>{nom(props.message)}</strong>
        </button>
        <a
          class={styles.permalien}
          href={chemin()}
          replace
          noscroll
          state={JSON.stringify(lieu.state)}
        >
          <time datetime={new Date(props.message.date * 1000).toISOString()}>
            {date.format(props.message.date * 1000)}
          </time>
        </a>
      </header>
      <Show when={ouverte()}>
        <Message message={props.message} fil={props.fil} cache={props.cache} />
      </Show>
      <ActionsMessage
        message={props.message}
        fil={props.fil}
        cache={props.cache}
        transferer={props.transferer}
        brouillon={props.brouillonTransfert}
      />
      {props.children}
    </article>
  );
}

function Pile(props: {
  fil: string;
  id?: string;
  cache: Lectures;
  courrier: Courrier;
  /** Vue d’où le fil a été ouvert : ses commandes y prennent leurs lettres. */
  origine: Vue;
  /** Après une commande qui retire le fil de sa liste. */
  quitter: () => void;
}) {
  const entree = props.cache.fil(props.fil);
  const naviguer = useNavigate();
  const redactions = props.courrier.redactions;
  const [locales, actualiserLocales] = createSignal(
    redactions.reponsesLocales(),
  );
  const position = window.history.state?.reponsePli;
  const [reponse, montrer] = createSignal<
    | {
        message: string;
        redaction: Redaction;
      }
    | undefined
  >(
    position?.fil === props.fil && position.compte === props.courrier.compte
      ? { message: position.message, redaction: redactions.ouvrir(position.id) }
      : undefined,
  );
  // L’entrée d’historique retient uniquement la rédaction ouverte dans cet onglet.
  createEffect(
    () => {
      const r = reponse();
      return (
        r?.redaction.etat() === "pret" && {
          compte: props.courrier.compte,
          fil: props.fil,
          message: r.message,
          id: r.redaction.id,
        }
      );
    },
    (repere) => {
      if (repere)
        window.history.replaceState(
          { ...window.history.state, reponsePli: repere },
          "",
        );
    },
  );
  function oublierPosition() {
    const { reponsePli: _ancienne, ...reste } = window.history.state ?? {};
    window.history.replaceState(reste, "");
  }
  function fermer() {
    oublierPosition();
    montrer(undefined);
    actualiserLocales(redactions.reponsesLocales());
    void entree
      .recharger()
      .then(() => actualiserLocales(redactions.reponsesLocales()));
  }
  const brouillon = (m: Entete, genre: GenreReponse) =>
    locales().get(m.id)?.[genre] ?? m.brouillons?.[genre];
  // La rédaction complète reviendra à cette lettre, dans ce fil.
  function agrandir(message: string, redaction: Redaction) {
    oublierPosition();
    naviguer(`/ecrire/${redaction.id}`, {
      state: { retour: cheminLettre(props.fil, message) },
    });
  }
  // Une réponse s’écrit sous sa lettre. Un transfert attend ses destinataires
  // dans la rédaction complète.
  function ecrire(genre: GenreReponse, m: Entete) {
    const id = brouillon(m, genre);
    const redaction = id
      ? redactions.ouvrir(id)
      : redactions.repondre(m.id, genre);
    if (genre === "forward" || genre === "forward-eml")
      agrandir(m.id, redaction);
    else montrer({ message: m.id, redaction });
  }
  const conversation = () => {
    const e = entree.etat();
    if (e.statut !== "pret") return;
    const dernier = e.valeur.at(-1);
    if (!dernier) return;
    const selection = props.id || dernier.id;
    if (!e.valeur.some((m) => m.id === selection)) return;
    return { messages: e.valeur, dernier, selection };
  };
  onSettled(() => props.cache.consulter(props.fil));
  return (
    <Show
      when={conversation()}
      fallback={
        <Show
          when={entree.etat().statut !== "chargement"}
          fallback={<p role="status">{t("threadLoading")}</p>}
        >
          <p role="alert">
            {t("threadUnavailable")}{" "}
            <button type="button" onClick={() => void entree.charger()}>
              {t("retry")}
            </button>
          </p>
        </Show>
      }
    >
      {(courant) => (
        <>
          <h1>{courant().dernier.objet || t("noSubject")}</h1>
          <p class={styles.participants}>
            <span class={layout.sr}>{t("participants")} </span>
            {participants(courant().messages)}
          </p>
          <div class={styles.pile}>
            <For each={courant().messages} keyed={(m) => m.id}>
              {(m) => (
                <Carte
                  message={m()}
                  fil={props.fil}
                  active={courant().selection === m().id}
                  cible={props.id}
                  transferer={() => ecrire("forward-eml", m())}
                  brouillonTransfert={brouillon(m(), "forward-eml")}
                  cache={props.cache}
                >
                  <Show when={reponse()?.message === m().id && reponse()} keyed>
                    {(enCours) => (
                      <ReponseRapide
                        redaction={enCours.redaction}
                        agrandir={() =>
                          agrandir(enCours.message, enCours.redaction)
                        }
                        fermee={fermer}
                      />
                    )}
                  </Show>
                </Carte>
              )}
            </For>
          </div>
          <div class={styles.actions}>
            {/* Une réponse à la fois : ses commandes reviennent à sa fermeture. */}
            <Show when={!reponse()}>
              <For each={reponses}>
                {([cle, icone, genre]) => {
                  const cible = createMemo(() => {
                    const { messages, dernier } = courant();
                    if (props.id)
                      return messages.find((m) => m.id === props.id) ?? dernier;
                    return (
                      messages.filter((m) => brouillon(m, genre)).at(-1) ??
                      dernier
                    );
                  });
                  return (
                    <CommandeReponse
                      libelle={cle}
                      icone={icone}
                      brouillon={brouillon(cible(), genre)}
                      ouvrir={() => ecrire(genre, cible())}
                    />
                  );
                }}
              </For>
            </Show>
            <CommandesPile
              courrier={props.courrier}
              fil={props.fil}
              vue={props.origine}
              marque={courant().dernier.pile}
            />
            <CommandesDepart
              courrier={props.courrier}
              vue={props.origine}
              cibles={() => [props.fil]}
              portee={courant().messages.length === 1 ? "message" : "fil"}
              apres={props.quitter}
            />
          </div>
        </>
      )}
    </Show>
  );
}
export default function EcranFil(props: { courrier: Courrier }) {
  const params = useParams<{ fil: string; id?: string }>();
  const lieu = useLocation<{ retour: string; origine?: Vue }>();
  const naviguer = useNavigate();
  // Chemin de la liste d’où le fil a été ouvert. Absent après une arrivée directe.
  const liste = () => lieu.state?.retour;
  function retour() {
    if (liste()) naviguer(-1);
    else naviguer("/reception", { replace: true });
  }
  // Les commandes prennent les lettres du fil dans cette vue.
  const origine = () =>
    lieu.state?.origine ?? vueDuChemin(liste() || "/reception");
  // Le fil a quitté sa liste. En lecture en série, le fil suivant s’ouvre.
  // Sinon la liste reprend sur la ligne voisine.
  function quitter(fil: string) {
    const entree = props.courrier.obtenirVue(origine());
    const suivant = props.courrier.lectureEnSerie
      ? avancer(entree, fil)
      : undefined;
    if (suivant)
      naviguer(`/fil/${encodeURIComponent(suivant)}`, {
        replace: true,
        state: lieu.state,
      });
    else retour();
  }
  return (
    <main class={layout.defilement}>
      <div class={styles.colonne}>
        <button class={styles.retour} type="button" onClick={retour}>
          ← {t("back")}
        </button>
        <Show when={params.fil} keyed>
          {(fil) => (
            <Pile
              fil={fil}
              id={params.id}
              cache={props.courrier.lectures}
              courrier={props.courrier}
              origine={origine()}
              quitter={() => quitter(fil)}
            />
          )}
        </Show>
      </div>
    </main>
  );
}
