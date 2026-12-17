import { useNavigate } from "@solidjs/router";
import { createSignal, For, onSettled, Show } from "solid-js";
import { clavier } from "../clavier/raccourcis";
import { annonces } from "../components/Annonces";
import { creerMenu } from "../components/menu";
import { type CleLibelle, t } from "../i18n";
import { Icone } from "../icons/Icone";
import type { Courrier, DestinationTri, Fil } from "../sync";
import { lectureUnique } from "../sync/au-retour";
import { type AccesFlux, etatFlux } from "../sync/flux";
import type { Lectures } from "../sync/lecture";
import type { Selection } from "../sync/selection";
import { annonceDepart } from "./annonces-departs";
import { CommandesClassement } from "./Classement";
import styles from "./courrier.module.css";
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
            <Rendu id={props.message} contenu={contenu} />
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
 * Gestes d’une lettre du Flux, comme sous l’avatar de The Feed. La destination choisie
 * pour l’expéditeur vaut pour ses lettres présentes et à venir, comme au tri.
 */
function MenuCarte(props: {
  fil: Fil;
  courrier: Courrier;
  objet: string;
  transferer: () => void;
  apres: () => void;
}) {
  const menu = creerMenu();
  const geste = (action: () => void) => () => {
    menu.fermer();
    action();
  };
  function mettreDeCote() {
    annonces.annoncer(`${t("stackAdded")} ${t("setAside")}`);
    void props.courrier.piles.changer("flux", props.fil.id, "de_cote", false);
  }
  function supprimer() {
    void props.courrier
      .obtenirVue("flux")
      .selection.partir("corbeille", [props.fil.id]);
    annonces.annoncer(annonceDepart("corbeille", 1));
    props.apres();
  }
  const destiner = (adresse: string, vers: DestinationTri) =>
    geste(() => void props.courrier.classement.destiner(adresse, vers));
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
          <button
            type="button"
            class={styles.choixCarte}
            aria-keyshortcuts="F"
            onClick={geste(props.transferer)}
          >
            {t("forward")}
          </button>
          <CommandesClassement
            courrier={props.courrier}
            vue="flux"
            cibles={() => [props.fil.id]}
            adresses={() => [props.fil.expediteur.adresse]}
            decrit={props.objet}
            apres={props.apres}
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
          <Show when={props.fil.expediteur.adresse}>
            {(adresse) => (
              <>
                <p class={styles.prochainesCarte}>
                  {t("feedNextFrom")} {adresse()}
                </p>
                <button
                  type="button"
                  class={styles.choixCarte}
                  onClick={destiner(adresse(), "reception")}
                >
                  {t("feedNextToInbox")}
                </button>
                <button
                  type="button"
                  class={styles.choixCarte}
                  onClick={destiner(adresse(), "justificatifs")}
                >
                  {t("feedNextToPaperTrail")}
                </button>
              </>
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
  courrier: Courrier;
  selection: Selection;
  focus: () => void;
  /** Rejoint la lettre dans son fil. */
  ouvrir: () => void;
  /** Après un départ : le focus rejoint une carte voisine. */
  apres: () => void;
  transferer: () => void;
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
            <time class={styles.date} datetime={date().toISOString()}>
              {dates().format(date())}
            </time>
          </button>
          <MenuCarte
            fil={props.fil}
            courrier={props.courrier}
            objet={objet()}
            transferer={props.transferer}
            apres={props.apres}
          />
        </header>
        <Show
          when={props.fil.message}
          fallback={<p class={styles.extrait}>{props.fil.extrait}</p>}
        >
          {(message) => (
            <LettreFlux
              message={message()}
              lectures={props.courrier.lectures}
            />
          )}
        </Show>
      </article>
    </li>
  );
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
  const naviguer = useNavigate();
  const nouvelles = () => {
    const visite = props.visite?.precedente();
    if (visite === undefined) return 0;
    return props.fils.filter((fil) => fil.date > visite).length;
  };
  function transferer(fil: Fil) {
    if (!fil.message) return;
    const redaction = props.courrier.redactions.repondre(
      fil.message,
      "forward",
    );
    naviguer(`/ecrire/${redaction.id}`, { state: { retour: "/flux" } });
  }
  onSettled(() => {
    props.visite?.assurer();
    return clavier.lier("transfererFlux", () => {
      const carte =
        document.activeElement?.closest<HTMLElement>("[data-carte]");
      const fil = props.fils.find((f) => f.id === carte?.dataset.carte);
      if (fil) transferer(fil);
    });
  });
  return (
    <ul class={styles.cartes} aria-label={props.titre}>
      <For each={props.fils} keyed={(fil) => fil.id}>
        {(fil) => (
          <>
            <Show when={nouvelles() && props.fils[0]?.id === fil().id}>
              <li class={styles.nouveaute}>{t("feedNewSinceVisit")}</li>
            </Show>
            <Show
              when={nouvelles() && props.fils[nouvelles()]?.id === fil().id}
            >
              <li class={styles.separationFlux} aria-hidden="true" />
            </Show>
            <CarteFlux
              fil={fil()}
              courrier={props.courrier}
              selection={props.selection}
              focus={() => props.focus(fil().id)}
              ouvrir={() => props.ouvrir(fil())}
              apres={() => props.apres(fil().id)}
              transferer={() => transferer(fil())}
            />
          </>
        )}
      </For>
    </ul>
  );
}
