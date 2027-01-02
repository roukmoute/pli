import {
  createRouter,
  useLocation,
  useNavigate,
  useParams,
} from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import {
  createEffect,
  createMemo,
  createSignal,
  Loading,
  lazy,
  onSettled,
  Show,
  untrack,
} from "solid-js";
import { AideClavier } from "../clavier/Aide";
import { clavier } from "../clavier/raccourcis";
import { annonces, ZoneAnnonces } from "../components/Annonces";
import { EnBulle, ZoneBulles } from "../components/Bulles";
import { t } from "../i18n";
import { Icone } from "../icons/Icone";
import Boites from "../session/Boites";
import type { Labels } from "../session/language";
import { Reconnexions } from "../session/Reconnexions";
import {
  type Courrier as CacheCourrier,
  creerCourrier,
  type Vue,
} from "../sync";
import {
  type ActionsUnifiees,
  actionsUnifiees,
  requeteDe,
} from "../sync/actions-unifiees";
import { relireAuRetour } from "../sync/au-retour";
import type { Conseil } from "../sync/bienvenue";
import type { CacheDisque } from "../sync/cache";
import { accesFlux } from "../sync/flux";
import { boiteDuFil, creerLectures } from "../sync/lecture";
import { choisirReception, receptionDeLOnglet } from "../sync/onglet";
import { CHEMIN_A_LA_SUITE, PILES } from "../sync/piles";
import {
  creerListeCommune,
  creerReceptionCommune,
  type ListeCommune,
  type VueReunie,
} from "../sync/reception-unifiee";
import { perimetreDe } from "../sync/recherche";
import { reunissable } from "../sync/recherche-reunie";
import { dossierDeVue } from "../sync/roles";
import type { LettreAccueil } from "../sync/session";
import { type BoiteAReconnecter, lireComptes } from "../sync/session";
import { creerWorkflows, Workflows } from "../sync/workflows";
import { AccesBoites } from "./AccesBoites";
import { BandeauAbsence, creerSuiviBoites } from "./BandeauAbsence";
import EcranBrouillons from "./Brouillons";
import { AnnonceClassement } from "./Classement";
import { Confirmation, ConfirmerGeste } from "./Confirmation";
import styles from "./courrier.module.css";
import { JoursCourrier } from "./DateCourrier";
import EcranEnvois from "./Envois";
import { suivreEcranVisible } from "./ecran";
import EcranFil from "./Fil";
import { PresentationRecyclage } from "./LettreRecyclage";
import Recyclage from "./Recyclage";
import PageRemontees, {
  creerRemonteesDeTete,
  SectionRemontees,
} from "./Remontees";
import Retour, { historiqueCourrier } from "./Retour";
import { ChoixWorkflow } from "./workflows/Suivi";

// La page Fichiers ne se charge qu’à sa première visite.
const LettreConseil = lazy(() => import("./bienvenue/LettreConseil"));
const Fiche = lazy(() => import("./fiche/Fiche"));
const EcranWorkflows = lazy(() => import("./workflows/Page"));
const EcranClips = lazy(() => import("./Clips"));
const EcranFichiers = lazy(() => import("./Fichiers"));
const EcranRegles = lazy(() => import("./Regles"));
const EcranAbsence = lazy(() => import("./Absence"));
const EcranReglages = lazy(() => import("./Reglages"));
const PileReponses = lazy(() => import("./PileReponses"));
const EcranALaSuite = lazy(() => import("./ALaSuite"));

import { appliquerPreferences, effacerApparence } from "../sync/preferences";
import {
  creerVisiteFlux,
  ListeFluxReunie,
  PresentationFlux,
  parBoite,
} from "./Flux";
import Formation, {
  creerInvitationFormation,
  InvitationFormation,
} from "./Formation";
import { Liste } from "./Liste";
import Menu from "./Menu";
import { nomDossier } from "./noms";
import { MessageSepare } from "./Original";
import { ChoixRangement } from "./Rangements";
import ReceptionCommune, {
  type CorpsCommun,
  LignesReunies,
} from "./ReceptionCommune";
import EcranRecherche, { RechercheRapide } from "./Recherche";
import EspaceRedaction from "./Redaction";
import { EtatStockage } from "./Stockage";
import EcranTri, { AnnonceTriTermine, PageNouveauxExpediteurs } from "./Tri";

interface Props {
  disque?: CacheDisque;
  compte: number;
  adresse: string;
  plusieurs?: boolean;
  textes: Labels;
  fermer: (bouton: HTMLButtonElement) => Promise<void>;
  echec: boolean;
  /** Ouvre le fil suivant après une action sur le fil ouvert. Attend son réglage. */
  lectureEnSerie?: boolean;
  /** Boîtes dont la messagerie refuse le secret enregistré. */
  aReconnecter?: BoiteAReconnecter[];
  /** La lettre d’accueil du recyclage attend en tête de la Réception. */
  lettreRecyclage?: LettreAccueil;
  conseils: Conseil[];
  actualiserConseils: (liste: Conseil[]) => void;
}

function Dossier(props: { cache: CacheCourrier }) {
  const params = useParams<{ id: string }>();
  onSettled(() => {
    void props.cache.dossiers.charger();
  });
  return (
    <Show when={Number(params.id)} keyed>
      {(id) => {
        // Le titre reprend le nom sous lequel le menu a ouvert ce dossier.
        const titre = () => {
          const catalogue = props.cache.dossiers.etat();
          const dossier = dossierDeVue(catalogue, `dossier/${id}`);
          return dossier ? nomDossier(catalogue, dossier) : t("folders");
        };
        return (
          <Liste courrier={props.cache} vue={`dossier/${id}`} titre={titre()} />
        );
      }}
    </Show>
  );
}

// Listes que « Toutes les boîtes » réunit : l’avatar dit cette portée sur chacune.
const LISTES_REUNIES: readonly string[] = [
  "/",
  "/reception",
  "/flux",
  "/justificatifs",
  ...PILES.map((p) => p.chemin),
];

function Barre(
  props: Props & {
    cache: CacheCourrier;
    suiviBoites: ReturnType<typeof creerSuiviBoites>;
    precedent?: string;
    children: JSX.Element;
  },
) {
  const lieu = useLocation<{ origine?: Vue }>();
  const lecture = () =>
    lieu.pathname.startsWith("/fil/") ||
    lieu.pathname.startsWith("/conseils/") ||
    lieu.pathname.startsWith("/recyclage") ||
    lieu.pathname === "/formation";
  const naviguer = useNavigate();
  const [menu, ouvrirMenu] = createSignal(false);
  let bulles!: HTMLDivElement;
  const [aide, afficherAide] = createSignal(false);
  let declencheur!: HTMLButtonElement;
  function fermerMenu(rendreFocus: boolean) {
    ouvrirMenu(false);
    if (rendreFocus)
      queueMicrotask(() => declencheur.focus({ preventScroll: true }));
  }
  // La recherche porte sur la vue ou le dossier affiché.
  const perimetre = () =>
    perimetreDe(lieu.pathname, lieu.state?.origine, lieu.search);
  // Raccourcis valables sur chaque écran du courrier, hors des champs de saisie.
  onSettled(() => {
    const retraits = [
      clavier.lier("menu", () =>
        menu() ? fermerMenu(true) : ouvrirMenu(true),
      ),
      clavier.lier("ecrire", () =>
        naviguer("/ecrire", {
          state: { retour: `${lieu.pathname}${lieu.search}` },
        }),
      ),
      clavier.lier("aide", () => afficherAide(true)),
    ];
    return () => {
      for (const retirer of retraits) retirer();
    };
  });
  // La page suit l’écran visible, que le clavier virtuel réduit.
  onSettled(() => suivreEcranVisible());
  return (
    <div class={styles.application}>
      <ZoneAnnonces annonces={annonces} />
      <header class={styles.barre}>
        <div class={styles.navigation}>
          <Retour
            precedent={props.precedent}
            dossiers={props.cache.dossiers}
            lecture={lecture()}
          />
          <RechercheRapide
            courrier={props.cache}
            perimetre={perimetre()}
            reunie={
              props.plusieurs &&
              receptionDeLOnglet() === "toutes" &&
              reunissable(perimetre())
            }
          />
        </div>
        <div class={styles.marque}>
          <button
            type="button"
            class={styles.raccourcis}
            aria-label={t("shortcutsTitle")}
            title={t("shortcutsTitle")}
            aria-haspopup="dialog"
            aria-keyshortcuts="?"
            onClick={() => afficherAide(true)}
          >
            <Icone nom="clavier" libelle={t("shortcutsTitle")} />
          </button>
          <button
            ref={declencheur}
            type="button"
            class={styles.declencheur}
            aria-label={t("menu")}
            title={t("menu")}
            aria-expanded={menu() ? "true" : "false"}
            aria-haspopup="dialog"
            aria-keyshortcuts="H"
            onClick={() => ouvrirMenu(true)}
          >
            <svg
              class={styles.logo}
              viewBox="0 0 70 30"
              fill="currentColor"
              role="img"
              aria-label="Pli"
            >
              <g
                transform="rotate(-10 16 15)"
                fill="none"
                stroke="currentColor"
                stroke-width="2.35"
                stroke-linejoin="round"
              >
                <rect x="2" y="5" width="28" height="20" rx="2" />
                <path d="M3 6l13 11L29 6M3 24l9-10m8 0 9 10" />
              </g>
              <path
                fill-rule="evenodd"
                d="M34 4h10a8 8 0 0 1 0 16h-4v6h-6Zm6 5v6h3.5a3 3 0 0 0 0-6Z"
              />
              <path d="M54 3h6v23h-6Zm9 7h6v16h-6Z" />
              <circle cx="66" cy="5.3" r="3.1" />
            </svg>
            <Icone nom="chevron" libelle={t("menu")} />
          </button>
        </div>
        <AccesBoites
          compte={props.compte}
          adresse={props.adresse}
          plusieurs={props.plusieurs}
          listeReunie={
            LISTES_REUNIES.includes(lieu.pathname) ||
            (lieu.pathname === "/recherche" && reunissable(perimetre()))
          }
          suivi={props.suiviBoites}
          conserver={props.cache.redactions.avantChangement}
        />
      </header>
      {/* Comme chez HEY, les bulles qui suivent un geste paraissent sous la barre. */}
      <div ref={bulles} class={styles.bulles} data-bulles>
        <AnnonceClassement courrier={props.cache} />
        <Confirmation confirmations={props.cache.confirmations} />
      </div>
      <Show when={props.cache.horsLigne()}>
        <p class={styles.horsLigne} role="status">
          {t("syncOffline")}
        </p>
      </Show>
      <EtatStockage
        disque={props.disque}
        enregistrer={props.cache.redactions.enregistrerEnLigne}
      />
      <Reconnexions boites={props.aReconnecter} />
      <ZoneBulles value={() => bulles}>
        <ConfirmerGeste value={props.cache.confirmations.preparer}>
          {props.children}
        </ConfirmerGeste>
      </ZoneBulles>
      <Show when={menu()}>
        <Menu courrier={props.cache} fermer={fermerMenu} />
      </Show>
      <Show when={aide()}>
        <AideClavier fermer={() => afficherAide(false)} />
      </Show>
      <Show when={props.cache.rangements.demande()}>
        {(demande) => (
          <ChoixRangement courrier={props.cache} demande={demande()} />
        )}
      </Show>
    </div>
  );
}

/**
 * Retour explicite à la Réception réunie : la boîte choisie valait jusque-là d’une liste
 * à l’autre.
 */
function RetourToutesBoites(props: { chemin?: string }) {
  const naviguer = useNavigate();
  return (
    <button
      type="button"
      class={styles.toutesLesBoites}
      onClick={() => {
        choisirReception("toutes");
        // La Réception d’une seule boîte a son chemin ; une autre liste reste où elle est.
        if (props.chemin) naviguer(props.chemin);
      }}
    >
      <span aria-hidden="true">
        <Icone nom="reception" libelle={t("backToAllMailboxes")} />
      </span>
      {t("backToAllMailboxes")}
    </button>
  );
}

export default function Courrier(props: Props) {
  const cache = creerCourrier(props.compte, props.lectureEnSerie, props.disque);
  // Les préférences du compte et de l’appareil s’appliquent dès leur lecture, puis à chaque
  // enregistrement. Hors du courrier, la page reprend son apparence par défaut.
  onSettled(() => {
    void cache.preferences.charger();
    return () => effacerApparence();
  });
  createEffect(
    () => {
      const etat = cache.preferences.etat();
      return etat.statut === "pret" ? etat.valeur : undefined;
    },
    (preferences) => {
      if (preferences) appliquerPreferences(preferences);
    },
  );
  // Un lien profond peut viser un fil d’une autre boîte de la session.
  async function chercherAilleurs(fil: string) {
    if (!props.plusieurs) return undefined;
    try {
      const { boites } = await lireComptes();
      const autres = boites
        .map((b) => b.id)
        .filter((id) => id !== props.compte);
      return await boiteDuFil(fil, autres);
    } catch {
      return undefined;
    }
  }
  const [presentation, presenter] = createSignal(
    untrack(() => props.lettreRecyclage),
  );
  const lettres = createMemo(() => {
    const recyclage = presentation();
    return recyclage ? [...props.conseils, recyclage] : props.conseils;
  });
  // La page « Comptes et réglages » sait de quelle page l’avatar l’a ouverte.
  function PageCompte() {
    const lieu = useLocation<{ retour?: string }>();
    return (
      <Boites
        compte={props.compte}
        adresse={props.adresse}
        toutes={
          props.plusieurs &&
          receptionDeLOnglet() === "toutes" &&
          LISTES_REUNIES.includes(lieu.state?.retour ?? "")
        }
        textes={props.textes}
        fermer={props.fermer}
        echec={props.echec}
        conserver={cache.redactions.avantChangement}
        aEnregistrer={cache.redactions.aEnregistrer}
        enregistrer={cache.redactions.enregistrerEnLigne}
      />
    );
  }
  // Le Flux de la boîte, comme The Feed : sa visite précédente et sa présentation.
  const visiteFlux = creerVisiteFlux();
  // Le dernier nouvel expéditeur trié, une bulle l’annonce sur la liste retrouvée.
  const [triTermine, annoncerTriTermine] = createSignal(false);
  const commune = creerReceptionCommune();
  // La sélection de la Réception réunie survit à l’ouverture d’un fil, comme celle d’une liste.
  const actionsCommunes = actionsUnifiees(
    commune.actualiser,
    () => commune.fenetre()?.boites ?? [],
    undefined,
    "reception",
    cache.confirmations.commencer,
  );
  // En tête de la Réception, les fils remontés et l’invitation à la formation se lisent au
  // premier affichage, puis au retour sur l’onglet : revenir d’un fil à la liste ne les
  // redemande pas.
  const remonteesDeTete = creerRemonteesDeTete();
  const invitation = creerInvitationFormation();
  const suiviBoites = creerSuiviBoites();
  const workflows = creerWorkflows(
    { id: props.compte, adresse: props.adresse },
    suiviBoites.boites,
    cache.confirmations.preparer,
  );
  onSettled(() => {
    suiviBoites.assurer();
    return suiviBoites.arreter;
  });
  onSettled(() =>
    relireAuRetour(() => {
      remonteesDeTete.relire();
      invitation.relire();
      suiviBoites.relire();
    }),
  );
  // Portée de l’onglet : toutes les boîtes réunies, ou la seule boîte choisie.
  const toutes = () => props.plusieurs && receptionDeLOnglet() === "toutes";
  const filtree = () => props.plusieurs && receptionDeLOnglet() === "filtre";
  // Dans une seule boîte, chaque liste offre le retour explicite à toutes les boîtes.
  const retourToutes = (chemin?: string) => (
    <Show when={filtree()}>
      <RetourToutesBoites chemin={chemin} />
    </Show>
  );
  const enteteReception = () => (
    <>
      {retourToutes("/reception")}
      <InvitationFormation invitation={invitation} />
      <SectionRemontees remontees={remonteesDeTete} />
    </>
  );
  let fermerCommune: (() => void) | undefined;
  function AccueilCommun() {
    onSettled(() => {
      fermerCommune ??= commune.demarrer();
    });
    return (
      <ReceptionCommune
        vue="reception"
        titre={t("inbox")}
        reception={commune}
        actions={actionsCommunes}
        entete={enteteReception()}
        presentation={lettres()}
        compte={props.compte}
        conserver={cache.redactions.avantChangement}
      />
    );
  }
  onSettled(() => () => fermerCommune?.());
  // Les autres listes réunies : chacune lit et suit sa vue dès son premier affichage,
  // jusqu’à la fermeture du courrier. Revenir sur une liste la retrouve à jour.
  const reunies = new Map<
    VueReunie,
    { liste: ListeCommune; actions: ActionsUnifiees; suivie: boolean }
  >();
  const arrets: (() => void)[] = [];
  async function actualiserReunies() {
    const listes = [...reunies.values()].map(({ liste }) => liste);
    if (fermerCommune) listes.push(commune);
    await Promise.all(listes.map((liste) => liste.actualiser()));
  }
  function reunie(vue: VueReunie) {
    let r = reunies.get(vue);
    if (!r) {
      const liste = creerListeCommune(vue);
      const actions = actionsUnifiees(
        liste.actualiser,
        () => liste.fenetre()?.boites ?? [],
        undefined,
        vue,
        cache.confirmations.commencer,
      );
      r = { liste, actions, suivie: false };
      reunies.set(vue, r);
    }
    return r;
  }
  function ListeReunie(p: {
    vue: VueReunie;
    titre: string;
    entete?: JSX.Element;
    corps?: (commun: CorpsCommun) => JSX.Element;
  }) {
    const r = reunie(p.vue);
    onSettled(() => {
      if (r.suivie) return;
      r.suivie = true;
      arrets.push(r.liste.demarrer());
    });
    return (
      <ReceptionCommune
        vue={p.vue}
        titre={p.titre}
        reception={r.liste}
        actions={r.actions}
        compte={props.compte}
        conserver={cache.redactions.avantChangement}
        entete={p.entete}
        corps={p.corps}
      />
    );
  }
  onSettled(() => () => {
    for (const arreter of arrets) arreter();
  });
  // Le Flux réuni lit chaque lettre dans sa boîte, et compte ses nouveautés depuis la
  // visite précédente du Flux de cette boîte.
  const lecturesDe = parBoite(props.compte, cache.lectures, (compte) =>
    creerLectures(() => {}, undefined, undefined, requeteDe(compte)),
  );
  const visiteDe = parBoite(props.compte, visiteFlux, (compte) =>
    creerVisiteFlux(accesFlux(requeteDe(compte))),
  );
  onSettled(cache.direct);
  onSettled(cache.redactions.activer);
  const liste = (vue: Vue, titre: () => string) => () => (
    <Liste courrier={cache} vue={vue} titre={titre()} />
  );
  const { historique, precedent } = historiqueCourrier(props.compte);
  const Routeur = createRouter({
    history: historique,
    routes: [
      {
        path: ["/", "/reception"],
        component: () => (
          <>
            <BandeauAbsence
              suivi={suiviBoites}
              compte={props.compte}
              toutes={toutes()}
            />
            <Show
              when={toutes()}
              fallback={
                <Liste
                  courrier={cache}
                  vue="reception"
                  titre={props.textes.inbox}
                  entete={enteteReception()}
                  presentation={lettres()}
                />
              }
            >
              <AccueilCommun />
            </Show>
          </>
        ),
      },
      {
        path: "/reception/boite",
        component: () => {
          onSettled(() => {
            if (props.plusieurs) choisirReception("filtre");
          });
          return (
            <>
              <BandeauAbsence suivi={suiviBoites} compte={props.compte} />
              <Liste
                courrier={cache}
                vue="reception"
                titre={props.textes.inbox}
                entete={enteteReception()}
                presentation={lettres()}
              />
            </>
          );
        },
      },
      {
        path: "/message/:fil/:id",
        component: () => <MessageSepare cache={cache.lectures} />,
      },
      {
        path: "/flux",
        component: () => (
          <Show
            when={toutes()}
            fallback={
              <Liste
                courrier={cache}
                vue="flux"
                titre={t("feed")}
                visite={visiteFlux}
                entete={retourToutes()}
              />
            }
          >
            <ListeReunie
              vue="flux"
              titre={t("feed")}
              entete={<PresentationFlux visite={visiteFlux} />}
              corps={(commun) => (
                <ListeFluxReunie
                  fils={commun.fils}
                  titre={t("feed")}
                  compte={props.compte}
                  courrier={cache}
                  reperes={commun.reperes}
                  selection={commun.selection}
                  lecturesDe={lecturesDe}
                  visiteDe={visiteDe}
                  ouvrir={commun.ouvrir}
                />
              )}
            />
          </Show>
        ),
      },
      {
        path: ["/workflows", "/workflows/:id"],
        component: () => (
          <Loading fallback={<p role="status">{t("workflowLoading")}</p>}>
            <EcranWorkflows conserver={cache.redactions.avantChangement} />
          </Loading>
        ),
      },
      {
        path: "/clips",
        component: () => (
          <Loading fallback={<p role="status">{t("clipsLoading")}</p>}>
            <EcranClips />
          </Loading>
        ),
      },
      {
        path: ["/fichiers", "/fichiers/mes-fichiers"],
        component: () => (
          <Loading fallback={<p role="status">{t("attachmentsLoading")}</p>}>
            <EcranFichiers adresse={props.adresse} />
          </Loading>
        ),
      },
      {
        path: ["/fil/:fil", "/fil/:fil/message/:id"],
        component: () => (
          <EcranFil
            courrier={cache}
            identite={props.adresse}
            chercherAilleurs={chercherAilleurs}
          />
        ),
      },
      {
        path: "/nouveaux-expediteurs",
        component: () => (
          <PageNouveauxExpediteurs
            tri={cache.tri}
            lectures={cache.lectures}
            boite={props.adresse}
            preparer={(id) => cache.redactions.repondre(id, "reply").id}
            annoncer={annoncerTriTermine}
          />
        ),
      },
      {
        path: "/correspondant",
        component: () => (
          <Loading fallback={<p role="status">{t("personLoading")}</p>}>
            <Fiche courrier={cache} />
          </Loading>
        ),
      },
      { path: "/compte", component: PageCompte },
      { path: "/compte/ajouter", component: PageCompte },
      {
        path: "/conseils/:sujet",
        component: () => (
          <Loading fallback={<p role="status">{t("loading")}</p>}>
            <LettreConseil
              adresse={props.adresse}
              lettres={props.conseils}
              actualiser={props.actualiserConseils}
            />
          </Loading>
        ),
      },
      { path: "/recyclage", component: () => <Recyclage /> },
      { path: "/remontees", component: () => <PageRemontees /> },
      {
        path: "/formation",
        component: () => <Formation invitation={invitation} />,
      },
      {
        path: "/recyclage/presentation",
        component: () => (
          <PresentationRecyclage
            adresse={props.adresse}
            lettre={presentation()}
            actualiser={presenter}
          />
        ),
      },
      {
        path: "/historique-du-tri",
        component: () => (
          <EcranTri
            mode="historique"
            tri={cache.tri}
            lectures={cache.lectures}
          />
        ),
      },
      {
        path: "/justificatifs",
        component: () => (
          <Show
            when={toutes()}
            fallback={
              <Liste
                courrier={cache}
                vue="justificatifs"
                titre={t("paperTrail")}
                entete={retourToutes()}
              />
            }
          >
            <ListeReunie
              vue="justificatifs"
              titre={t("paperTrail")}
              corps={(commun) => <LignesReunies commun={commun} />}
            />
          </Show>
        ),
      },
      { path: "/favoris", component: liste("favoris", () => t("favorites")) },
      ...PILES.map((p) => ({
        path: p.chemin,
        component: () => {
          const lieu = useLocation();
          return (
            <Show
              when={
                p.marque === "repondre_plus_tard" &&
                !new URLSearchParams(lieu.search).has("liste")
              }
              fallback={
                <Show
                  when={toutes()}
                  fallback={
                    <Liste
                      courrier={cache}
                      vue={p.marque}
                      titre={t(p.titre)}
                      entete={retourToutes()}
                    />
                  }
                >
                  <ListeReunie vue={p.marque as VueReunie} titre={t(p.titre)} />
                </Show>
              }
            >
              <Loading
                fallback={<p role="status">{t("replyInOrderLoading")}</p>}
              >
                <PileReponses
                  courrier={cache}
                  compte={props.compte}
                  lecturesDe={lecturesDe}
                  toutes={Boolean(toutes())}
                  retour={retourToutes()}
                />
              </Loading>
            </Show>
          );
        },
      })),
      {
        path: CHEMIN_A_LA_SUITE,
        component: () => (
          <Loading fallback={<p role="status">{t("replyInOrderLoading")}</p>}>
            <EcranALaSuite courrier={cache} identite={props.adresse} />
          </Loading>
        ),
      },
      {
        path: "/dossier/:id",
        matchFilters: { id: /^[1-9]\d*$/ },
        component: () => <Dossier cache={cache} />,
      },
      {
        path: ["/ecrire", "/ecrire/:id"],
        component: () => null,
      },
      {
        path: "/brouillons",
        component: () => <EcranBrouillons courrier={cache} />,
      },
      {
        path: "/recherche",
        component: () => (
          <EcranRecherche
            courrier={cache}
            toutes={toutes()}
            actualiser={actualiserReunies}
          />
        ),
      },
      {
        path: "/envois",
        component: () => {
          const naviguer = useNavigate();
          return (
            <EcranEnvois
              rouvrir={(brouillon) =>
                naviguer(`/ecrire/${brouillon}`, {
                  state: { retour: "/envois" },
                })
              }
            />
          );
        },
      },
      {
        path: "/regles",
        component: () => (
          <Loading fallback={<p role="status">{t("rulesLoading")}</p>}>
            <EcranRegles dossiers={cache.dossiers} />
          </Loading>
        ),
      },
      {
        path: "/absence",
        component: () => (
          <Loading fallback={<p role="status">{t("absenceLoading")}</p>}>
            <EcranAbsence actualiser={suiviBoites.relire} />
          </Loading>
        ),
      },
      {
        path: "/reglages",
        component: () => (
          <Loading fallback={<p role="status">{t("settingsLoading")}</p>}>
            <EcranReglages
              reglages={cache.reglages}
              trousseau={cache.trousseau}
              preferences={cache.preferences}
            />
          </Loading>
        ),
      },
    ],
  });
  return (
    <Workflows value={workflows}>
      <Routeur>
        {(route) => {
          const lieu = useLocation();
          return (
            <Show
              when={lieu.pathname.startsWith("/message/")}
              fallback={
                <JoursCourrier>
                  <Barre
                    {...props}
                    cache={cache}
                    suiviBoites={suiviBoites}
                    precedent={precedent()}
                  >
                    {route.children}
                    <EspaceRedaction
                      courrier={cache}
                      identite={props.adresse}
                    />
                    <Show when={triTermine()}>
                      <EnBulle>
                        <AnnonceTriTermine
                          fermer={() => annoncerTriTermine(false)}
                        />
                      </EnBulle>
                    </Show>
                  </Barre>
                </JoursCourrier>
              }
            >
              {route.children}
            </Show>
          );
        }}
      </Routeur>
      <ChoixWorkflow suivi={workflows} />
    </Workflows>
  );
}
