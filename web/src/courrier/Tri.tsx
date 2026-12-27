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
import { creerMenu } from "../components/menu";
import { t } from "../i18n";
import { formateur } from "../i18n/dates";
import { Icone } from "../icons/Icone";
import type { DestinationTri, Expediteur, ListeTri, Tri } from "../sync";
import type { Lectures } from "../sync/lecture";
import type { LettreTri } from "../sync/tri-api";
import layout from "./courrier.module.css";
import { Message } from "./Message";
import styles from "./tri.module.css";
import { ViderTri } from "./ViderTri";

const dates = formateur({ dateStyle: "medium", timeStyle: "short" });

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
  const menu = creerMenu();
  const oui = () => t(props.question ? "screenYes" : "accept");
  const non = () => t(props.question ? "screenNo" : "refuse");
  function accepter(destination: DestinationTri) {
    menu.fermer();
    props.avancer?.();
    void props.tri.accepterExpediteur(props.entree, destination);
  }
  return (
    <div class={styles.commandes} onFocusOut={menu.quitter}>
      <span class={styles.accepter}>
        <button
          type="button"
          class={styles.oui}
          onClick={() => accepter(props.entree.destination)}
        >
          <span aria-hidden="true">
            <Icone nom={props.question ? "oui" : "coche"} libelle={oui()} />
          </span>
          {oui()}
        </button>
        <button
          ref={menu.bouton}
          type="button"
          class={styles.fleche}
          aria-label={t("routeTo")}
          aria-expanded={menu.ouvert() ? "true" : "false"}
          onClick={menu.basculer}
          onKeyDown={menu.clavier}
        >
          <Icone nom="chevron" libelle={t("routeTo")} />
        </button>
        <Show when={menu.ouvert()}>
          <fieldset
            class={styles.destinations}
            aria-label={t("routeTo")}
            onKeyDown={menu.clavier}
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
          <Icone nom={props.question ? "non" : "fermer"} libelle={non()} />
        </span>
        {non()}
      </button>
    </div>
  );
}

type Suite = (
  entree: Expediteur,
  lettre: LettreTri,
  geste: "lu" | "repondre",
) => void;

/** La dernière lettre de l’expéditeur, dépliée sous sa ligne, sans la marquer lue. */
function Apercu(props: {
  lettre: LettreTri;
  entree: Expediteur;
  boite?: string;
  suite?: Suite;
  lectures: Lectures;
}) {
  const instant = () => new Date(props.lettre.date * 1000);
  return (
    <>
      <Show when={props.suite}>
        <div class={styles.meta}>
          <Show when={props.boite}>
            <span>
              {t("screenMailbox")} · <bdi>{props.boite}</bdi>
            </span>
          </Show>
          <time datetime={instant().toISOString()}>
            {dates().format(instant())}
          </time>
        </div>
      </Show>
      <Message
        message={{
          id: props.lettre.id,
          objet: props.lettre.objet,
          nom: props.lettre.nom,
          adresse: props.entree.adresse,
          destinataires: {},
          date: props.lettre.date,
          non_lu: props.lettre.non_lu,
        }}
        fil={props.lettre.fil}
        cache={props.lectures}
        lectureSeule
      />
      <Show when={props.suite}>
        {(agir) => (
          <footer class={styles.suite}>
            <strong>{t("screenAnd")}</strong>
            <button
              type="button"
              onClick={() => agir()(props.entree, props.lettre, "repondre")}
            >
              <span aria-hidden="true">
                <Icone nom="repondre" libelle={t("reply")} />
              </span>
              {t("reply")}
            </button>
            <button
              type="button"
              onClick={() => agir()(props.entree, props.lettre, "lu")}
            >
              <span aria-hidden="true">
                <Icone nom="lu" libelle={t("markRead")} />
              </span>
              {t("markRead")}
            </button>
          </footer>
        )}
      </Show>
    </>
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
  boite?: string;
  suite?: Suite;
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
              entree={props.entree}
              boite={props.boite}
              suite={props.suite}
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

function AvisDecision(props: { tri: Tri }) {
  const conflit = () => {
    const avis = props.tri.avis();
    return avis?.type === "conflit" ? avis.entree : undefined;
  };
  const echec = () => {
    const avis = props.tri.avis();
    return avis?.type === "erreur" ? avis.adresse : undefined;
  };
  return (
    <>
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
    </>
  );
}

type Ecran =
  | { mode: "attente"; repondre: (id: string) => void }
  | { mode: "historique" };

export default function EcranTri(
  props: Ecran & {
    tri: Tri;
    lectures: Lectures;
    boite?: string;
    /** Retour à la liste d’où la page a été ouverte, par « Terminé » ou après le dernier tri. */
    revenir?: () => void;
    /** Annonce, ou retire, la bulle du tri terminé. */
    annoncer?: (termine: boolean) => void;
  },
) {
  let titre!: HTMLHeadingElement;
  const catalogue = props.tri[props.mode];
  const enAttente = props.mode === "attente";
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
  const [lectureEchouee, echecLecture] = createSignal(false);
  let presente = true;
  onSettled(() => () => {
    presente = false;
  });
  // La décision retire la ligne immédiatement. Seule sa confirmation
  // autorise la lecture ou la création d'une réponse au message déplié.
  const suite: Suite | undefined = enAttente
    ? (entree, lettre, geste) => {
        marquerDecide(false);
        echecLecture(false);
        void props.tri.accepterExpediteur(entree, "reception", () => {
          if (!presente) return;
          if (geste === "repondre") props.repondre(lettre.id);
          else
            void props.lectures.ouvrir(lettre.id, lettre.fil).then(
              () => marquerDecide(true),
              () => echecLecture(true),
            );
        });
      }
    : undefined;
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
      <div class={enAttente ? styles.attente : layout.colonne}>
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
            {t(enAttente ? "screener" : "screenHistory")}
          </h1>
          <Show
            when={enAttente}
            fallback={<a href="/reception">{t("inbox")}</a>}
          >
            <a
              class={styles.guide}
              href="/formation"
              title={t("trainingRow")}
              aria-label={t("trainingRow")}
              state={JSON.stringify({ retour: "/nouveaux-expediteurs" })}
            >
              <Icone nom="cle" libelle={t("trainingRow")} />
            </a>
          </Show>
        </header>
        <Show
          when={enAttente}
          fallback={<p class={styles.explication}>{t("screenScope")}</p>}
        >
          <p class={styles.intro}>
            {t("screenIntro")}
            <span>{t("screenChoice")}</span>
          </p>
          <div class={styles.question}>
            <strong>{t("screenQuestion")}</strong>
            <ViderTri
              tri={props.tri}
              boite={props.boite}
              disponible={
                Boolean(contenu()?.expediteurs.length) &&
                !perime() &&
                !props.tri.intentions().length
              }
              commencer={() => marquerDecide(false)}
            />
          </div>
          <Show when={lectureEchouee()}>
            <p role="alert">{t("screenReadFailed")}</p>
          </Show>
        </Show>
        <AvisDecision tri={props.tri} />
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
              <div>
                <For
                  each={visibles(page().expediteurs)}
                  keyed={(e) => e.adresse}
                  fallback={
                    <p role="status" class={styles.vide}>
                      {t(enAttente ? "noScreening" : "noDecisions")}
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
                      boite={props.boite}
                      suite={suite}
                      decider={() => marquerDecide(true)}
                    />
                  )}
                </For>
              </div>
              <Show when={page().suite}>
                <button
                  type="button"
                  class={styles.suivants}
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
        <Show when={enAttente}>
          <footer class={styles.portee}>
            {t("screenScope")}{" "}
            <a href="/historique-du-tri">{t("screenHistory")}</a>
          </footer>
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
  boite?: string;
  preparer: (id: string) => string;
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
      boite={props.boite}
      repondre={(id) => {
        naviguer(`/ecrire/${props.preparer(id)}`, {
          state: { retour: "/nouveaux-expediteurs" },
        });
      }}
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
