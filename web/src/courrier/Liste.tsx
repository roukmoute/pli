import { useNavigate } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import {
  createEffect,
  createSignal,
  For,
  Match,
  onSettled,
  Show,
  Switch,
  untrack,
} from "solid-js";
import { lierLignes } from "../clavier/lignes";
import { clavier } from "../clavier/raccourcis";
import { annonces } from "../components/Annonces";
import { t } from "../i18n";
import { formateur } from "../i18n/dates";
import { Icone } from "../icons/Icone";
import type { Courrier, Fil, PageFils, Section, Vue } from "../sync";
import {
  arrivesDevant,
  filsDe,
  fusionnerFils,
  type Suite,
} from "../sync/fenetre";
import { CHEMIN_A_LA_SUITE, cheminVue } from "../sync/piles";
import { comparerFils } from "../sync/projection-tri";
import type { LettreAccueil } from "../sync/session";
import { CommandesClassement } from "./Classement";
import styles from "./courrier.module.css";
import { suivreDefilement } from "./defilement";
import { ListeFlux, PresentationFlux, type VisiteFlux } from "./Flux";
import { InvitationTri } from "./InvitationTri";
import { GroupeFils } from "./LettreRecyclage";
import { Ligne } from "./Ligne";
import { PileBas } from "./PileBas";
import { PilesReception } from "./Piles";
import { DepotDossiers } from "./Rangements";
import { BarreSelection } from "./Selection";

// Date et heure complètes, réglées par la langue, le fuseau et le format choisis.
const instants = formateur({ dateStyle: "short", timeStyle: "medium" });

// Accès flottant en haut de la zone : il ne déplace aucune ligne en apparaissant.
function Nouveautes(props: { nombre: number; voir: () => void }) {
  return (
    <div class={styles.nouveautes} aria-live="polite">
      <Show when={props.nombre}>
        <button type="button" class={styles.pastille} onClick={props.voir}>
          {t("news")} <strong>{props.nombre}</strong>
        </button>
      </Show>
    </div>
  );
}

// Le défilement demande la suite de lui-même. Le bouton reste le repli au clavier.
function PageSuivante(props: { suite: Suite }) {
  return (
    <div class={styles.suite}>
      <button
        type="button"
        class={styles.suivants}
        aria-busy={props.suite.enCours() ? "true" : "false"}
        onClick={() => void props.suite.charger()}
      >
        {t("moreThreads")}
      </button>
      <Show when={props.suite.echec()}>
        <p role="alert" class={styles.echecSuite}>
          {t("moreThreadsError")}
        </p>
      </Show>
    </div>
  );
}

// Le courrier qui arrive s’entend, sans relire la liste ni dépendre du défilement.
function annoncerArrivees(fils: () => Fil[], titre: () => string) {
  let plusRecent: Fil | undefined;
  createEffect(fils, (courants) => {
    const arrives = arrivesDevant(plusRecent, courants).length;
    if (arrives)
      annonces.annoncer(
        `${arrives} ${t(arrives === 1 ? "arrivalOne" : "arrivalMany")} ${titre()}`,
      );
    const tete = courants[0];
    if (tete && (!plusRecent || comparerFils(tete, plusRecent) < 0))
      plusRecent = tete;
  });
}

export function Liste(props: {
  vue: Vue;
  titre: string;
  courrier: Courrier;
  /** En tête de la Réception : les lettres de Pli, accueil du recyclage et fils remontés. */
  entete?: JSX.Element;
  presentation?: LettreAccueil[];
  /** Visite du Flux de la boîte : sa marque de nouveautés et sa présentation. */
  visite?: VisiteFlux;
}) {
  const naviguer = useNavigate();
  const entree = props.courrier.obtenirVue(props.vue);
  const retour = () =>
    location.pathname === "/reception/boite"
      ? "/reception/boite"
      : cheminVue(props.vue);
  onSettled(() => props.courrier.afficherVue(entree));
  const etat = entree.etat;
  const page = () => {
    const e = etat();
    return e.statut === "pret" ? e.valeur : undefined;
  };
  const perime = () => {
    const e = etat();
    return e.statut === "pret" && e.perime;
  };
  annoncerArrivees(
    () => {
      const p = page();
      return p ? fusionnerFils(filsDe(p)) : [];
    },
    () => props.titre,
  );
  const dateCache = () => {
    const courant = etat();
    return courant.statut === "pret" && courant.dateCache;
  };
  let zone!: HTMLElement;
  // J, K et les flèches parcourent les lignes ; X coche celle au focus ; Maj étend la
  // sélection, Ctrl+A coche tout et Échap la vide.
  onSettled(() =>
    lierLignes(() => zone, "[data-fil]", clavier, entree.selection),
  );
  let titre!: HTMLHeadingElement;
  let actualisee = false;
  const defilement = suivreDefilement(
    entree,
    () => zone,
    () => actualisee,
  );
  createEffect(etat, (courant) => {
    if (
      courant.statut === "pret" &&
      !courant.perime &&
      courant.valeur.couverture.import_en_cours
    ) {
      const timer = window.setTimeout(
        () => void props.courrier.chargerVue(props.vue),
        1000,
      );
      return () => window.clearTimeout(timer);
    }
  });

  function retenir(section: Section, fil: string) {
    entree.repere.section = section;
    entree.repere.fil = fil;
    entree.sauverRepere();
  }

  // Ouvre le fil en retenant sa place et ses voisins, pour le retour à la liste.
  // Avec une lettre, le fil s’ouvre sur elle.
  function ouvrir(section: Section, fils: Fil[], fil: Fil, lettre?: string) {
    retenir(section, fil.id);
    const liste = fils.map((f) => f.id);
    const suivantes = liste.splice(liste.indexOf(fil.id));
    entree.repere.lecture = {
      fil: fil.id,
      section,
      ordre: suivantes.concat(liste.reverse()),
    };
    entree.sauverRepere();
    const message = lettre ? `/message/${encodeURIComponent(lettre)}` : "";
    naviguer(`/fil/${encodeURIComponent(fil.id)}${message}`, {
      state: { retour: retour(), origine: props.vue },
    });
  }

  // Le Flux et les Justificatifs se lisent d’un trait, du plus récent au plus ancien,
  // lus ou non. Chaque ligne rejoint sa lettre dans son fil.
  const chronologique = () =>
    props.vue === "flux" || props.vue === "justificatifs";
  const suite = (contenu: PageFils) => fusionnerFils(filsDe(contenu));
  function rejoindre(contenu: PageFils, fil: Fil) {
    ouvrir("nouveaux", suite(contenu), fil, fil.message);
  }

  // Une ligne classée quitte la liste : le focus rejoint sa voisine, ou le titre.
  function voisine(fil: string) {
    const lignes = Array.from(zone.querySelectorAll<HTMLElement>("[data-fil]"));
    const rang = lignes.findIndex((ligne) => ligne.dataset.fil === fil);
    const cible = lignes[rang + 1] || lignes[rang - 1] || titre;
    cible.focus({ preventScroll: true });
  }

  // Fils en cours de glisser : la sélection si la ligne saisie en fait partie, sinon elle seule.
  const [glisses, glisser] = createSignal<string[]>();
  function saisir(fil: string) {
    const choisis = entree.selection.choisis();
    const presents = page();
    const lot = presents
      ? [...presents.nouveaux, ...presents.deja_vus]
          .map((f) => f.id)
          .filter((id) => choisis.has(id))
      : [];
    glisser(lot.includes(fil) ? lot : [fil]);
  }

  onSettled(() => {
    function actualiser() {
      actualisee = true;
      void props.courrier.chargerVue(props.vue);
    }
    if (!untrack(page) || document.hidden) {
      actualiser();
      return;
    }
    // Laisser le navigateur peindre le cache avant la relecture et les changements
    // annoncés en direct. Un onglet masqué ne reçoit plus de frames.
    let terminer!: () => void;
    entree.rendu = new Promise<void>((fin) => {
      terminer = fin;
    });
    function liberer() {
      document.removeEventListener("visibilitychange", liberer);
      delete entree.rendu;
      terminer();
    }
    document.addEventListener("visibilitychange", liberer);
    let prochaineFrame = requestAnimationFrame(() => {
      prochaineFrame = requestAnimationFrame(() => {
        liberer();
        actualiser();
      });
    });
    return () => {
      cancelAnimationFrame(prochaineFrame);
      liberer();
    };
  });

  return (
    <main
      ref={zone}
      class={styles.defilement}
      onScroll={defilement.mesurer}
      onPointerMove={defilement.pointer}
      onPointerLeave={defilement.quitter}
    >
      <div class={`${styles.colonne} ${styles.listeCourrier}`}>
        <Nouveautes nombre={entree.arrivees.nombre()} voir={defilement.debut} />
        <Show when={glisses()}>
          {(lot) => (
            <DepotDossiers
              courrier={props.courrier}
              vue={props.vue}
              cibles={lot()}
              deposer={() => glisser(undefined)}
            />
          )}
        </Show>
        <header class={styles.enteteListe} data-vue={props.vue}>
          <h1 ref={titre} tabindex="-1">
            {props.titre}
          </h1>
          <Show
            when={props.vue === "reception" && page()?.expediteurs_en_attente}
          >
            {(attente) => (
              <button
                type="button"
                class={styles.tri}
                onClick={() =>
                  naviguer("/nouveaux-expediteurs", {
                    state: { retour: retour(), origine: props.vue },
                  })
                }
              >
                <InvitationTri nombre={attente()} />
              </button>
            )}
          </Show>
          <a
            href="/ecrire"
            class={styles.ecrire}
            aria-label={t("compose")}
            title={t("compose")}
            aria-keyshortcuts="W C"
            state={JSON.stringify({ retour: retour() })}
          >
            <Icone nom="ajouter" libelle={t("compose")} />
            <span>{t("compose")}</span>
          </a>
          <Show when={props.vue === "repondre_plus_tard" && page()?.total}>
            <a href={CHEMIN_A_LA_SUITE} class={styles.aLaSuite}>
              {t("replyInOrder")}
            </a>
          </Show>
        </header>
        <Switch>
          <Match when={page()}>
            {(contenu) => (
              <>
                <Show when={perime()}>
                  <p role="status">
                    <Show when={dateCache()} fallback={t("staleList")}>
                      {(date) =>
                        `${t("cachedAt")} ${instants().format(date())}`
                      }
                    </Show>{" "}
                    <button
                      type="button"
                      onClick={() => void props.courrier.chargerVue(props.vue)}
                    >
                      {t("retry")}
                    </button>
                  </p>
                </Show>
                {props.entete}
                <BarreSelection
                  ids={[...contenu().nouveaux, ...contenu().deja_vus].map(
                    (f) => f.id,
                  )}
                  selection={entree.selection}
                  courrier={props.courrier}
                  vue={props.vue}
                  total={contenu().total}
                  enPartance={entree.enPartance()}
                  titre={titre}
                />
                <Show when={chronologique()}>
                  <Show when={props.vue === "flux" && props.visite}>
                    {(visite) => <PresentationFlux visite={visite()} />}
                  </Show>
                  <Show
                    when={filsDe(contenu()).length}
                    fallback={
                      <p class={styles.vide}>
                        {t(
                          props.vue === "flux"
                            ? "emptyFeed"
                            : "emptyPaperTrail",
                        )}
                      </p>
                    }
                  >
                    <Show
                      when={props.vue === "flux"}
                      fallback={
                        <ul class={styles.recus} aria-label={props.titre}>
                          <For each={suite(contenu())} keyed={(fil) => fil.id}>
                            {(fil) => (
                              <Ligne
                                compacte
                                fil={fil()}
                                selection={entree.selection}
                                glisser={(enCours) =>
                                  enCours
                                    ? saisir(fil().id)
                                    : glisser(undefined)
                                }
                                focus={() => retenir("nouveaux", fil().id)}
                                ouvrir={() => rejoindre(contenu(), fil())}
                              >
                                <span class={styles.classer}>
                                  <CommandesClassement
                                    courrier={props.courrier}
                                    vue="justificatifs"
                                    cibles={() => [fil().id]}
                                    adresses={() => [fil().expediteur.adresse]}
                                    decrit={`objet-${fil().id}`}
                                    apres={() => voisine(fil().id)}
                                    class={styles.boutonLot}
                                  />
                                </span>
                              </Ligne>
                            )}
                          </For>
                        </ul>
                      }
                    >
                      <ListeFlux
                        fils={suite(contenu())}
                        titre={props.titre}
                        courrier={props.courrier}
                        selection={entree.selection}
                        visite={props.visite}
                        focus={(fil) => retenir("nouveaux", fil)}
                        ouvrir={(fil) => rejoindre(contenu(), fil)}
                        apres={voisine}
                      />
                    </Show>
                  </Show>
                </Show>
                <For
                  each={
                    chronologique() ? [] : (["nouveaux", "deja_vus"] as const)
                  }
                >
                  {(section) => (
                    <section
                      class={styles.section}
                      data-section={section}
                      aria-labelledby={`titre-${section}`}
                    >
                      <h2 id={`titre-${section}`}>
                        {t(
                          section === "nouveaux" ? "newThreads" : "seenThreads",
                        )}
                      </h2>
                      <GroupeFils
                        section={section}
                        fils={contenu()[section]}
                        presentation={props.presentation}
                      >
                        {(fil) => (
                          <Ligne
                            fil={fil()}
                            selection={entree.selection}
                            glisser={(enCours) =>
                              enCours ? saisir(fil().id) : glisser(undefined)
                            }
                            focus={() => retenir(section, fil().id)}
                            ouvrir={() =>
                              ouvrir(section, contenu()[section], fil())
                            }
                          />
                        )}
                      </GroupeFils>
                    </section>
                  )}
                </For>
                <Show when={contenu().curseur_suivant}>
                  <PageSuivante suite={entree.suite} />
                </Show>
                <Show when={props.vue === "reception"}>
                  <PilesReception
                    courrier={props.courrier}
                    totaux={contenu().piles}
                  />
                  <PileBas apercu={contenu().reponses} retour={retour()} />
                </Show>
              </>
            )}
          </Match>
          <Match when={etat().statut === "erreur"}>
            <p role="alert">
              {t("listError")}{" "}
              <button
                type="button"
                onClick={() => void props.courrier.chargerVue(props.vue)}
              >
                {t("retry")}
              </button>
            </p>
          </Match>
          <Match when={etat().statut === "chargement"}>
            <p role="status">{t("listLoading")}</p>
          </Match>
        </Switch>
      </div>
    </main>
  );
}
