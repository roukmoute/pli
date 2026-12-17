import { useNavigate } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import { createSignal, For, onSettled, Show } from "solid-js";
import { clavier } from "../clavier/raccourcis";
import { annonces } from "../components/Annonces";
import { creerMenu } from "../components/menu";
import { type CleLibelle, t } from "../i18n";
import { Icone } from "../icons/Icone";
import type { Courrier, DestinationTri, Fil } from "../sync";
import { cheminDuFil } from "../sync/actions-unifiees";
import { lectureUnique } from "../sync/au-retour";
import { type AccesFlux, etatFlux } from "../sync/flux";
import type { Lectures } from "../sync/lecture";
import type { Selection } from "../sync/selection";
import { annonceDepart } from "./annonces-departs";
import { BoutonsClassement } from "./Classement";
import styles from "./courrier.module.css";
import { EtiquetteBoite, type Repere } from "./Etiquettes";
import { dates, nomDe, objetDe, Portrait } from "./Ligne";
import { Rendu } from "./Message";

// Distance à la zone visible sous laquelle une lettre se charge.
const APPROCHE = "600px 0px";

/**
 * Visite du Flux, comme The Feed de HEY : lue au premier affichage dans la boîte, elle
 * rend la visite précédente, qui place la marque des nouveautés, et dit si la
 * présentation a déjà été vue. Revenir d’une lettre au Flux ne la redemande pas.
 */
export function creerVisiteFlux(acces: AccesFlux = etatFlux) {
  const [precedente, publier] = createSignal<number>();
  // Tant que la visite n’est pas lue, la présentation attend au lieu de clignoter.
  const [presentee, marquer] = createSignal(true);
  async function lire() {
    try {
      const visite = await acces.visiter();
      publier(visite.precedente ?? undefined);
      marquer(visite.presentee);
    } catch {
      // Le Flux se lit sans marque ni présentation.
    }
  }
  return {
    precedente,
    presentee,
    ...lectureUnique(lire),
    async presenter() {
      marquer(true);
      await acces.presenter().catch(() => {});
    },
  };
}
export type VisiteFlux = ReturnType<typeof creerVisiteFlux>;

const ETAPES: readonly (readonly [CleLibelle, CleLibelle])[] = [
  ["feedIntroTitleOne", "feedIntroTextOne"],
  ["feedIntroTitleTwo", "feedIntroTextTwo"],
  ["feedIntroTitleThree", "feedIntroTextThree"],
];

/** Présentation du Flux en trois cartes, comme chez HEY, une fois par boîte. */
export function PresentationFlux(props: { visite: VisiteFlux }) {
  const [rang, avancer] = createSignal(0);
  const etape = () => ETAPES[rang()];
  return (
    <Show when={!props.visite.presentee()}>
      <section
        class={styles.presentationFlux}
        aria-labelledby="presentation-flux"
      >
        <p class={styles.texteFormation} aria-hidden="true">
          {rang() + 1} / {ETAPES.length}
        </p>
        <h2 id="presentation-flux" class={styles.titreFormation}>
          {t(etape()[0])}
        </h2>
        <p class={styles.texteFormation}>{t(etape()[1])}</p>
        <Show
          when={rang() < ETAPES.length - 1}
          fallback={
            <button
              type="button"
              class={styles.boutonFormation}
              onClick={() => void props.visite.presenter()}
            >
              {t("feedIntroDone")}
            </button>
          }
        >
          <button
            type="button"
            class={styles.boutonFormation}
            onClick={() => avancer(rang() + 1)}
          >
            {t("feedIntroNext")}
          </button>
        </Show>
      </section>
    </Show>
  );
}

/**
 * Lettre dépliée, comme dans The Feed : sa mise en forme, images distantes bloquées tant
 * qu’on ne les autorise pas, sur une hauteur limitée que « Voir plus… » agrandit. Elle se
 * charge à l’approche de la zone visible, sans marquer la lettre lue.
 */
function LettreFlux(props: { message: string; lectures: Lectures }) {
  const ressource = props.lectures.corps(props.message);
  const [deplie, deplier] = createSignal(false);
  let zone!: HTMLDivElement;
  const disponible = () => {
    const etat = ressource.etat();
    return etat.statut === "pret" && etat.valeur.etat === "disponible"
      ? etat.valeur.contenu
      : undefined;
  };
  onSettled(() => {
    const veille = new IntersectionObserver(
      (entrees) => {
        if (!entrees.some((entree) => entree.isIntersecting)) return;
        veille.disconnect();
        void ressource.charger();
      },
      { rootMargin: APPROCHE },
    );
    veille.observe(zone);
    return () => veille.disconnect();
  });
  return (
    <div
      ref={zone}
      class={styles.lettreFlux}
      data-deplie={deplie() ? "oui" : undefined}
    >
      <Show
        when={disponible()}
        keyed
        fallback={
          <p role="status">
            {t(
              ressource.etat().statut === "chargement"
                ? "feedLetterLoading"
                : "feedLetterUnavailable",
            )}
          </p>
        }
      >
        {(contenu) => (
          <>
            <Rendu
              id={props.message}
              contenu={contenu}
              requete={props.lectures.requete}
            />
            <button
              type="button"
              class={styles.voirPlus}
              aria-expanded={deplie() ? "true" : "false"}
              onClick={() => deplier(!deplie())}
            >
              {t(deplie() ? "feedSeeLess" : "feedSeeMore")}
            </button>
          </>
        )}
      </Show>
    </div>
  );
}

/**
 * Ce que les gestes d’une carte font de sa lettre. Sans `transferer` ni `destiner`, la
 * carte ne les propose pas : une lettre d’une autre boîte se transfère, et son expéditeur
 * se décide, une fois ouverte dans sa boîte.
 */
export interface GestesCarte {
  transferer?: () => void;
  classer: (vers: DestinationTri) => void;
  mettreDeCote: () => void;
  supprimer: () => void;
  destiner?: (adresse: string, vers: DestinationTri) => void;
}

/**
 * Gestes d’une lettre du Flux, comme sous l’avatar de The Feed. La destination choisie
 * pour l’expéditeur vaut pour ses lettres présentes et à venir, comme au tri.
 */
function MenuCarte(props: {
  fil: Fil;
  objet: string;
  gestes: GestesCarte;
  apres: () => void;
}) {
  const menu = creerMenu();
  const geste = (action: () => void) => () => {
    menu.fermer();
    action();
  };
  function mettreDeCote() {
    annonces.annoncer(`${t("stackAdded")} ${t("setAside")}`);
    props.gestes.mettreDeCote();
  }
  function supprimer() {
    props.gestes.supprimer();
    annonces.annoncer(annonceDepart("corbeille", 1));
    props.apres();
  }
  function classer(vers: DestinationTri) {
    props.gestes.classer(vers);
    props.apres();
  }
  return (
    <div class={styles.actionsCarte} onFocusOut={menu.quitter}>
      <button
        ref={menu.bouton}
        type="button"
        class={styles.boutonActions}
        aria-label={t("feedLetterActions")}
        aria-describedby={props.objet}
        aria-expanded={menu.ouvert() ? "true" : "false"}
        onClick={menu.basculer}
        onKeyDown={menu.clavier}
      >
        <Icone nom="plus" libelle={t("feedLetterActions")} />
      </button>
      <Show when={menu.ouvert()}>
        <fieldset
          class={styles.menuCarte}
          aria-label={t("feedLetterActions")}
          onKeyDown={menu.clavier}
        >
          <Show when={props.gestes.transferer} keyed>
            {(transferer) => (
              <button
                type="button"
                class={styles.choixCarte}
                aria-keyshortcuts="F"
                onClick={geste(transferer)}
              >
                {t("forward")}
              </button>
            )}
          </Show>
          <BoutonsClassement
            depuis="flux"
            classer={classer}
            decrit={props.objet}
            class={styles.choixCarte}
          />
          <button
            type="button"
            class={styles.choixCarte}
            onClick={geste(mettreDeCote)}
          >
            {t("putAside")}
          </button>
          <button
            type="button"
            class={styles.choixCarte}
            onClick={geste(supprimer)}
          >
            {t("feedDeleteLetter")}
          </button>
          <Show when={props.gestes.destiner} keyed>
            {(destiner) => (
              <Show when={props.fil.expediteur.adresse}>
                {(adresse) => (
                  <>
                    <p class={styles.prochainesCarte}>
                      {t("feedNextFrom")} {adresse()}
                    </p>
                    <button
                      type="button"
                      class={styles.choixCarte}
                      onClick={geste(() => destiner(adresse(), "reception"))}
                    >
                      {t("feedNextToInbox")}
                    </button>
                    <button
                      type="button"
                      class={styles.choixCarte}
                      onClick={geste(() =>
                        destiner(adresse(), "justificatifs"),
                      )}
                    >
                      {t("feedNextToPaperTrail")}
                    </button>
                  </>
                )}
              </Show>
            )}
          </Show>
        </fieldset>
      </Show>
    </div>
  );
}

/** Carte du Flux : une lettre dépliée, sans lu ni non-lu, et ses gestes. */
export function CarteFlux(props: {
  fil: Fil;
  /** Lectures de la boîte de la lettre. */
  lectures: Lectures;
  gestes: GestesCarte;
  /** Dans le Flux réuni, la boîte de la lettre. */
  boite?: Repere;
  selection: Selection;
  focus: () => void;
  /** Rejoint la lettre dans son fil. */
  ouvrir: () => void;
  /** Après un départ : le focus rejoint une carte voisine. */
  apres: () => void;
}) {
  const date = () => new Date(props.fil.date * 1000);
  const objet = () => `objet-${props.fil.id}`;
  return (
    <li
      class={styles.carteFlux}
      data-carte={props.fil.id}
      data-choisi={
        props.selection.choisis().has(props.fil.id) ? "oui" : undefined
      }
    >
      <article aria-labelledby={objet()}>
        <header>
          <Portrait fil={props.fil} selection={props.selection} />
          <button
            type="button"
            class={styles.enteteCarte}
            data-fil={props.fil.id}
            onFocus={props.focus}
            onClick={props.ouvrir}
          >
            <span class={styles.correspondant}>{nomDe(props.fil)}</span>
            <span id={objet()} class={styles.objetCarte}>
              {objetDe(props.fil)}
            </span>
            {/* Comme sur une ligne réunie, l’étiquette de la boîte précède la date. */}
            <span class={styles.date}>
              <Show when={props.boite}>
                {(boite) => (
                  <>
                    <EtiquetteBoite boite={boite()} />
                    <span class={styles.sr}>
                      {t("mailboxNamed")} {boite().adresse}
                    </span>
                  </>
                )}
              </Show>
              <time datetime={date().toISOString()}>
                {dates().format(date())}
              </time>
            </span>
          </button>
          <MenuCarte
            fil={props.fil}
            objet={objet()}
            gestes={props.gestes}
            apres={props.apres}
          />
        </header>
        <Show
          when={props.fil.message}
          fallback={<p class={styles.extrait}>{props.fil.extrait}</p>}
        >
          {(message) => (
            <LettreFlux message={message()} lectures={props.lectures} />
          )}
        </Show>
      </article>
    </li>
  );
}

/**
 * Les cartes du Flux, de la plus récente à la plus ancienne. « Nouveau depuis votre
 * dernière visite » coiffe les `nouvelles` premières, et une ligne les sépare des autres.
 */
function Cartes<F extends Fil>(props: {
  fils: F[];
  titre: string;
  nouvelles: number;
  carte: (fil: () => F) => JSX.Element;
}) {
  return (
    <ul class={styles.cartes} aria-label={props.titre}>
      <For each={props.fils} keyed={(fil) => fil.id}>
        {(fil) => (
          <>
            <Show when={props.nouvelles && props.fils[0]?.id === fil().id}>
              <li class={styles.nouveaute}>{t("feedNewSinceVisit")}</li>
            </Show>
            <Show
              when={
                props.nouvelles && props.fils[props.nouvelles]?.id === fil().id
              }
            >
              <li class={styles.separationFlux} aria-hidden="true" />
            </Show>
            {props.carte(fil)}
          </>
        )}
      </For>
    </ul>
  );
}

/** Ouvre le transfert d’une lettre de la boîte de l’onglet, depuis le Flux. */
function transfert(
  courrier: Courrier,
  naviguer: ReturnType<typeof useNavigate>,
) {
  return (message: string | undefined) => {
    if (!message) return;
    const redaction = courrier.redactions.repondre(message, "forward");
    naviguer(`/ecrire/${redaction.id}`, { state: { retour: "/flux" } });
  };
}

/** F transfère la lettre dont la carte a le focus, quand elle se transfère d’ici. */
function lierTransfert<F extends Fil>(
  fils: () => F[],
  transferer: (fil: F) => void,
) {
  return clavier.lier("transfererFlux", () => {
    const carte = document.activeElement?.closest<HTMLElement>("[data-carte]");
    const fil = fils().find((f) => f.id === carte?.dataset.carte);
    if (fil) transferer(fil);
  });
}

/**
 * Le Flux comme The Feed de HEY : les lettres dépliées, de la plus récente à la plus
 * ancienne, sans lu ni non-lu. « Nouveau depuis votre dernière visite » coiffe les
 * lettres arrivées depuis la visite précédente, et une ligne les sépare des autres.
 * F transfère la lettre dont la carte a le focus.
 */
export function ListeFlux(props: {
  fils: Fil[];
  titre: string;
  courrier: Courrier;
  selection: Selection;
  visite?: VisiteFlux;
  focus: (fil: string) => void;
  ouvrir: (fil: Fil) => void;
  apres: (fil: string) => void;
}) {
  const transferer = transfert(props.courrier, useNavigate());
  const nouvelles = () => {
    const visite = props.visite?.precedente();
    if (visite === undefined) return 0;
    return props.fils.filter((fil) => fil.date > visite).length;
  };
  function gestes(fil: () => Fil): GestesCarte {
    const courrier = props.courrier;
    return {
      transferer: () => transferer(fil().message),
      classer: (vers) =>
        void courrier.classement.classer("flux", [fil().id], vers, [
          fil().expediteur.adresse,
        ]),
      mettreDeCote: () =>
        void courrier.piles.changer("flux", fil().id, "de_cote", false),
      supprimer: () =>
        void courrier
          .obtenirVue("flux")
          .selection.partir("corbeille", [fil().id]),
      destiner: (adresse, vers) =>
        void courrier.classement.destiner(adresse, vers),
    };
  }
  onSettled(() => {
    props.visite?.assurer();
    return lierTransfert(
      () => props.fils,
      (fil) => transferer(fil.message),
    );
  });
  return (
    <Cartes
      fils={props.fils}
      titre={props.titre}
      nouvelles={nouvelles()}
      carte={(fil) => (
        <CarteFlux
          fil={fil()}
          lectures={props.courrier.lectures}
          gestes={gestes(fil)}
          selection={props.selection}
          focus={() => props.focus(fil().id)}
          ouvrir={() => props.ouvrir(fil())}
          apres={() => props.apres(fil().id)}
        />
      )}
    />
  );
}

/** Lettre du Flux réuni : sa boîte, et son fil dans celle-ci. */
export type FilReuni = Fil & { compte: number; original: string };

/** Une valeur par boîte, créée à la première demande ; la boîte de l’onglet a la sienne. */
export function parBoite<T>(
  compte: number,
  propre: T,
  creer: (compte: number) => T,
) {
  const autres = new Map<number, T>();
  return (boite: number) => {
    if (boite === compte) return propre;
    let valeur = autres.get(boite);
    if (valeur === undefined) {
      valeur = creer(boite);
      autres.set(boite, valeur);
    }
    return valeur;
  };
}

/**
 * Le Flux de toutes les boîtes, chaque lettre avec l’étiquette de sa boîte. Elle se lit
 * dans sa boîte ; la classer, la mettre de côté ou la supprimer agit dans sa boîte. Les
 * nouveautés de chaque boîte se comptent depuis la visite précédente de son Flux.
 */
export function ListeFluxReunie(props: {
  fils: FilReuni[];
  titre: string;
  /** Boîte de l’onglet : ses lettres se transfèrent et décident de leur expéditeur d’ici. */
  compte: number;
  courrier: Courrier;
  reperes: ReadonlyMap<number, Repere>;
  selection: Selection;
  lecturesDe: (compte: number) => Lectures;
  visiteDe: (compte: number) => VisiteFlux;
  ouvrir: (compte: number, chemin: string) => void;
}) {
  const transferer = transfert(props.courrier, useNavigate());
  let liste!: HTMLDivElement;
  // Les lettres nouvelles de leur boîte, en tête, coiffées comme dans une seule boîte.
  const nouvelles = () => {
    let rang = 0;
    for (const fil of props.fils) {
      const visite = props.visiteDe(fil.compte).precedente();
      if (visite === undefined || fil.date <= visite) break;
      rang++;
    }
    return rang;
  };
  // Après un départ, le focus rejoint la carte suivante, ou la précédente.
  function voisine(id: string) {
    const entetes = Array.from(
      liste.querySelectorAll<HTMLElement>("[data-fil]"),
    );
    const rang = entetes.findIndex((entete) => entete.dataset.fil === id);
    const cible = entetes[rang + 1] || entetes[rang - 1];
    cible?.focus({ preventScroll: true });
  }
  const propre = (fil: FilReuni) => fil.compte === props.compte;
  function gestes(fil: () => FilReuni): GestesCarte {
    const selection = props.selection;
    return {
      transferer: propre(fil()) ? () => transferer(fil().message) : undefined,
      classer: (vers) =>
        void selection.partir(
          "changer_destination",
          [fil().id],
          undefined,
          vers,
        ),
      mettreDeCote: () => void selection.empiler([fil().id], "de_cote"),
      supprimer: () => void selection.partir("corbeille", [fil().id]),
      destiner: propre(fil())
        ? (adresse, vers) =>
            void props.courrier.classement.destiner(adresse, vers)
        : undefined,
    };
  }
  onSettled(() => {
    for (const compte of new Set(props.fils.map((fil) => fil.compte)))
      props.visiteDe(compte).assurer();
    return lierTransfert(
      () => props.fils.filter(propre),
      (fil) => transferer(fil.message),
    );
  });
  return (
    <div ref={liste}>
      <Cartes
        fils={props.fils}
        titre={props.titre}
        nouvelles={nouvelles()}
        carte={(fil) => (
          <CarteFlux
            fil={fil()}
            lectures={props.lecturesDe(fil().compte)}
            gestes={gestes(fil)}
            boite={props.reperes.get(fil().compte)}
            selection={props.selection}
            focus={() => {}}
            ouvrir={() => props.ouvrir(fil().compte, cheminDuFil(fil()))}
            apres={() => voisine(fil().id)}
          />
        )}
      />
    </div>
  );
}
