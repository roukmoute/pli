import { useLocation, useNavigate } from "@solidjs/router";
import {
  createEffect,
  createSignal,
  createUniqueId,
  For,
  onSettled,
  Show,
} from "solid-js";
import { Avatar } from "../components/Avatar";
import { t } from "../i18n";
import { Icone } from "../icons/Icone";
import type { DestinationTri, Expediteur, ListeTri, Tri } from "../sync";
import type { Lectures } from "../sync/lecture";
import type { LettreTri } from "../sync/tri-api";
import layout from "./courrier.module.css";
import { Message } from "./Message";
import styles from "./tri.module.css";

const libelles = {
  reception: "inbox",
  flux: "feed",
  justificatifs: "paperTrail",
} as const;
const destinations = ["reception", "flux", "justificatifs"] as const;

function decision(entree: Expediteur) {
  return entree.etat === "refuse"
    ? t("screenRefused")
    : t(libelles[entree.destination]);
}

/**
 * Comme chez HEY : « Oui » accepte vers la destination de l’expéditeur, la Réception d’un
 * nouveau venu, et sa flèche en propose une autre, choisie en un geste ; « Non » refuse.
 * Le menu se replie par Échap ou quand le focus le quitte.
 */
function Commandes(props: {
  entree: Expediteur;
  tri: Tri;
  /** Page des nouveaux expéditeurs : on y répond « Oui » ou « Non ». */
  question?: boolean;
  avancer?: () => void;
}) {
  const [menu, deplier] = createSignal(false);
  let fleche!: HTMLButtonElement;
  const oui = () => t(props.question ? "screenYes" : "accept");
  const non = () => t(props.question ? "screenNo" : "refuse");
  function accepter(destination: DestinationTri) {
    deplier(false);
    props.avancer?.();
    void props.tri.accepterExpediteur(props.entree, destination);
  }
  function replier(e: KeyboardEvent) {
    if (e.key !== "Escape" || !menu()) return;
    e.preventDefault();
    deplier(false);
    fleche.focus();
  }
  return (
    <div
      class={styles.commandes}
      onFocusOut={(e) => {
        const vers = e.relatedTarget as Node | null;
        if (vers && !e.currentTarget.contains(vers)) deplier(false);
      }}
    >
      <span class={styles.accepter}>
        <button
          type="button"
          class={styles.oui}
          onClick={() => accepter(props.entree.destination)}
        >
          <span aria-hidden="true">
            <Icone nom="coche" libelle={oui()} />
          </span>
          {oui()}
        </button>
        <button
          ref={fleche}
          type="button"
          class={styles.fleche}
          aria-label={t("routeTo")}
          aria-expanded={menu() ? "true" : "false"}
          onClick={() => deplier(!menu())}
          onKeyDown={replier}
        >
          <Icone nom="chevron" libelle={t("routeTo")} />
        </button>
        <Show when={menu()}>
          <fieldset
            class={styles.destinations}
            aria-label={t("routeTo")}
            onKeyDown={replier}
          >
            <For each={destinations}>
              {(d) => (
                <button
                  type="button"
                  class={styles.destination}
                  aria-current={
                    d === props.entree.destination ? "true" : undefined
                  }
                  onClick={() => accepter(d)}
                >
                  <span aria-hidden="true">
                    <Icone nom={d} libelle={t(libelles[d])} />
                  </span>
                  {t(libelles[d])}
                </button>
              )}
            </For>
          </fieldset>
        </Show>
      </span>
      <button
        type="button"
        class={styles.non}
        onClick={() => {
          props.avancer?.();
          void props.tri.refuserExpediteur(props.entree);
        }}
      >
        <span aria-hidden="true">
          <Icone nom="fermer" libelle={non()} />
        </span>
        {non()}
      </button>
    </div>
  );
}

/** La dernière lettre de l’expéditeur, dépliée sous sa ligne, sans la marquer lue. */
function Apercu(props: {
  lettre: LettreTri;
  adresse: string;
  lectures: Lectures;
}) {
  return (
    <Message
      message={{
        id: props.lettre.id,
        objet: props.lettre.objet,
        nom: props.lettre.nom,
        adresse: props.adresse,
        destinataires: {},
        date: props.lettre.date,
        non_lu: false,
      }}
      fil={props.lettre.fil}
      cache={props.lectures}
      lectureSeule
    />
  );
}

function LigneTri(props: {
  entree: Expediteur;
  tri: Tri;
  mode: ListeTri;
  lectures: Lectures;
  titre: () => HTMLHeadingElement;
  charger: (operation: () => Promise<void>) => void;
  decider: () => void;
}) {
  const derniere = () => props.entree.messages[0];
  const nom = () => derniere()?.nom || props.entree.adresse;
  // Comme chez HEY, un clic sur la lettre la déplie sous la ligne ; un second la replie.
  const [deplie, deplier] = createSignal(false);
  const apercu = createUniqueId();
  let article!: HTMLElement;
  function avancer() {
    if (props.mode !== "attente") return;
    props.decider();
    const titre =
      article.nextElementSibling?.querySelector("h2") ?? props.titre();
    titre.focus({ preventScroll: true });
  }
  return (
    <article
      ref={article}
      class={styles.expediteur}
      aria-label={props.entree.adresse}
    >
      <div class={styles.ligne}>
        <Avatar nom={nom()} />
        <div class={styles.texte}>
          <div class={styles.qui}>
            <h2 tabindex="-1">{nom()}</h2>
            <Show when={derniere()?.nom}>
              <p>{props.entree.adresse}</p>
            </Show>
            <Show when={props.mode === "historique"}>
              <p class={styles.decision}>{decision(props.entree)}</p>
            </Show>
          </div>
          <Show when={derniere()}>
            {(m) => (
              <button
                type="button"
                class={styles.lettre}
                aria-expanded={deplie() ? "true" : "false"}
                aria-controls={apercu}
                onClick={() => deplier(!deplie())}
              >
                <strong>{m().objet || t("noSubject")}</strong>{" "}
                <span>{m().extrait}</span>
              </button>
            )}
          </Show>
        </div>
        <Show when={props.entree.revision} keyed>
          {(_revision) => (
            <Commandes
              entree={props.entree}
              tri={props.tri}
              question={props.mode === "attente"}
              avancer={avancer}
            />
          )}
        </Show>
      </div>
      <div id={apercu} class={styles.apercu} hidden={!deplie()}>
        <Show when={deplie() && derniere()}>
          {(m) => (
            <Apercu
              lettre={m()}
              adresse={props.entree.adresse}
              lectures={props.lectures}
            />
          )}
        </Show>
      </div>
      <Show when={props.mode === "historique"}>
        <details class={styles.lettres}>
          <summary>{t("senderMail")}</summary>
          <For
            each={props.entree.messages}
            fallback={<p>{t("noRemainingMail")}</p>}
          >
            {(m) => (
              <p>
                <span>{m.objet || t("noSubject")}</span>
                <small>{m.extrait}</small>
              </p>
            )}
          </For>
          <Show when={props.entree.suivant}>
            <button
              type="button"
              onClick={() =>
                props.charger(() =>
                  props.tri.lettresSuivantes(props.mode, props.entree),
                )
              }
            >
              {t("moreMail")}
            </button>
          </Show>
        </details>
      </Show>
    </article>
  );
}

export default function EcranTri(props: {
  mode: ListeTri;
  tri: Tri;
  lectures: Lectures;
  /** Retour à la liste d’où la page a été ouverte, par « Terminé » ou après le dernier tri. */
  revenir?: () => void;
  /** Annonce, ou retire, la bulle du tri terminé. */
  annoncer?: (termine: boolean) => void;
}) {
  let titre!: HTMLHeadingElement;
  const catalogue = props.tri[props.mode];
  type Lecture = { cle: string; operation: () => Promise<void> };
  const [erreur, signaler] = createSignal<Lecture>();
  const [lectures, publierLectures] = createSignal<string[]>([]);
  const enCours = new Set<string>();
  const contenu = () => {
    const e = catalogue.etat();
    return e.statut === "pret" ? e.valeur : undefined;
  };
  const perime = () => {
    const e = catalogue.etat();
    return e.statut === "pret" && e.perime;
  };
  const visibles = (expediteurs: Expediteur[]) => {
    const actifs = new Set(props.tri.intentions().map((i) => i.entree.adresse));
    return expediteurs.filter((e) => !actifs.has(e.adresse));
  };
  const conflit = () => {
    const avis = props.tri.avis();
    return avis?.type === "conflit" ? avis.entree : undefined;
  };
  const echec = () => {
    const avis = props.tri.avis();
    return avis?.type === "erreur" ? avis.adresse : undefined;
  };
  async function charger(cle: string, operation: () => Promise<void>) {
    if (enCours.has(cle)) return;
    enCours.add(cle);
    publierLectures([...enCours]);
    signaler(undefined);
    try {
      await operation();
    } catch {
      signaler({ cle, operation });
    } finally {
      enCours.delete(cle);
      publierLectures([...enCours]);
    }
  }
  onSettled(() => {
    void catalogue.charger();
    props.annoncer?.(false);
  });
  // Comme chez HEY, le dernier expéditeur trié ici, une fois la décision confirmée, la page
  // rend la liste d’où elle a été ouverte et annonce le tri terminé.
  const [decide, marquerDecide] = createSignal(false);
  const termine = () => {
    const page = contenu();
    return Boolean(
      decide() &&
        page &&
        !page.suite &&
        visibles(page.expediteurs).length === 0 &&
        props.tri.intentions().length === 0 &&
        !props.tri.avis(),
    );
  };
  createEffect(termine, (fini) => {
    if (!fini) return;
    props.annoncer?.(true);
    props.revenir?.();
  });
  return (
    <main class={layout.defilement}>
      <div class={layout.colonne}>
        <header class={styles.entete}>
          <Show when={props.revenir}>
            <button
              type="button"
              class={styles.termine}
              onClick={() => props.revenir?.()}
            >
              {t("screenFinish")}
            </button>
          </Show>
          <h1 ref={titre} tabindex="-1">
            {t(props.mode === "attente" ? "screener" : "screenHistory")}
          </h1>
          <Show when={props.mode === "historique"}>
            <a href="/reception">{t("inbox")}</a>
          </Show>
        </header>
        <p class={styles.explication}>
          <Show when={props.mode === "attente"}>
            <strong>{t("screenQuestion")}</strong>{" "}
          </Show>
          {t("screenScope")}{" "}
          <Show when={props.mode === "attente"}>
            <a href="/formation">{t("trainingAgain")}</a>
          </Show>
        </p>
        <Show when={conflit()}>
          {(entree) => (
            <section role="alert" class={styles.avis}>
              <p>
                {t("screenConflict")} <strong>{entree().adresse}</strong> ·{" "}
                {decision(entree())}
              </p>
              <Commandes entree={entree()} tri={props.tri} />
              <button type="button" onClick={props.tri.fermerAvis}>
                {t("closeNotice")}
              </button>
            </section>
          )}
        </Show>
        <Show when={echec()}>
          {(adresse) => (
            <p role="alert">
              {t("screenSaveError")} {adresse()}
            </p>
          )}
        </Show>
        <Show
          when={erreur() || perime() || catalogue.etat().statut === "erreur"}
        >
          <p role="alert">
            {t("screenLoadError")}{" "}
            <button
              type="button"
              onClick={() => {
                const lecture = erreur();
                if (lecture) void charger(lecture.cle, lecture.operation);
                else void charger("catalogue", catalogue.charger);
              }}
            >
              {t("retry")}
            </button>
          </p>
        </Show>
        <Show
          when={contenu()}
          fallback={
            <Show when={catalogue.etat().statut === "chargement"}>
              <p role="status">{t("screenLoading")}</p>
            </Show>
          }
        >
          {(page) => (
            <>
              <For
                each={visibles(page().expediteurs)}
                keyed={(e) => e.adresse}
                fallback={
                  <p role="status" class={styles.vide}>
                    {t(
                      props.mode === "attente" ? "noScreening" : "noDecisions",
                    )}
                  </p>
                }
              >
                {(entree) => (
                  <LigneTri
                    entree={entree()}
                    mode={props.mode}
                    tri={props.tri}
                    lectures={props.lectures}
                    titre={() => titre}
                    charger={(f) => void charger(entree().adresse, f)}
                    decider={() => marquerDecide(true)}
                  />
                )}
              </For>
              <Show when={page().suite}>
                <button
                  type="button"
                  disabled={lectures().includes("suite")}
                  onClick={() =>
                    void charger("suite", () => props.tri.suite(props.mode))
                  }
                >
                  {t("moreSenders")}
                </button>
              </Show>
            </>
          )}
        </Show>
      </div>
    </main>
  );
}

/**
 * « Nouveaux expéditeurs » : « Terminé », en haut à gauche comme chez HEY, revient comme le
 * bouton Retour des autres pages, à la liste d’où la page a été ouverte, sinon à la Réception.
 */
export function PageNouveauxExpediteurs(props: {
  tri: Tri;
  lectures: Lectures;
  annoncer: (termine: boolean) => void;
}) {
  const lieu = useLocation<{ retour?: string }>();
  const naviguer = useNavigate();
  function revenir() {
    if (lieu.state?.retour) naviguer(-1);
    else naviguer("/reception", { replace: true });
  }
  return (
    <EcranTri
      mode="attente"
      tri={props.tri}
      lectures={props.lectures}
      revenir={revenir}
      annoncer={props.annoncer}
    />
  );
}

/** Bulle du tri terminé, en haut de l’écran comme les autres annonces. */
export function AnnonceTriTermine(props: { fermer: () => void }) {
  return (
    <aside class={layout.annonce}>
      <p role="status">{t("screenAllDone")}</p>
      <button
        type="button"
        class={layout.fermerBulle}
        aria-label={t("dismissNotice")}
        onClick={() => props.fermer()}
      >
        <Icone nom="fermer" libelle={t("dismissNotice")} />
      </button>
    </aside>
  );
}
