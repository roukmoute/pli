import { createSignal } from "solid-js";
import { creerTrousseau } from "../pgp/trousseau";
import { request } from "./api";
import { creerArborescence } from "./arborescence";
import { creerArchives } from "./archives";
import type { CacheDisque } from "./cache";
import { creerClassement } from "./classement";
import { creerConfirmations } from "./confirmations";
import { type Partance, partances } from "./departs";
import { conclureOperation, projeterAttentes } from "./effets";
import { suivreVues } from "./evenements";
import { creerArrivees, creerSuite, integrer, relire } from "./fenetre";
import { creerReglagesRedaction } from "./identites";
import { appliquerLecture, creerLectures } from "./lecture";
import { marquerRepere, repereOnglet } from "./onglet";
import { creerOperations, type TypeOperation } from "./operations";
import { lireDossiers, lirePage, type Tranche } from "./pages-api";
import { creerPiles, estPile, type Pile } from "./piles";
import { creerPreferences } from "./preferences";
import { amorcerVue, projeterTri } from "./projection-tri";
import { creerRangements } from "./rangements";
import { creerRedactions } from "./redaction";
import { type Etat, ressource } from "./ressource";
import { creerSelection } from "./selection";
import { creerTri } from "./tri";
import type { DestinationTri, IntentionTri } from "./tri-api";

export type Vue =
  | "reception"
  | "flux"
  | "justificatifs"
  | "favoris"
  | Pile
  | `dossier/${number}`;
export type Section = "nouveaux" | "deja_vus";

export interface Fil {
  id: string;
  objet: string;
  expediteur: { nom: string | null; adresse: string | null };
  extrait: string;
  date: number;
  /** Dernière ouverture retenue pour le classement, en microsecondes Unix. */
  ouverture?: number;
  nombre_messages: number;
  groupe?: string;
  etiquette?: string;
  alerte?: boolean;
  non_lu: boolean;
  etoile: boolean;
  piece_jointe: boolean;
  repondu: boolean;
  transfere: boolean;
  /** Dans la Corbeille ou les Indésirables : le fil ne sait pas où revenir. */
  sans_origine?: boolean;
  /** Lettre la plus récente du fil dans cette liste : celle que montre sa ligne. */
  message?: string;
  /** Posé par le navigateur tant que la messagerie n’a pas confirmé l’action. */
  attente?: { etoile?: boolean; lu?: boolean };
}

export interface ApercuReponses {
  total: number;
  fils: (Pick<Fil, "id" | "objet" | "expediteur"> & { compte: number })[];
}

export interface PageFils {
  reponses?: ApercuReponses;
  compte: number;
  vue?: string;
  dossier?: number;
  nouveaux: Fil[];
  deja_vus: Fil[];
  /** Nombre de fils de la liste entière, pages non chargées comprises. */
  total?: number;
  revision: number;
  expediteurs_en_attente: number;
  curseur_suivant: string | null;
  couverture: { import_en_cours: boolean; proportion_indexee: number | null };
  compteurs: { reception: number; flux: number; justificatifs: number };
  piles?: Record<Pile, number>;
}

export interface Dossier {
  id: number;
  path: string;
  delimiter: string | null;
  role: "inbox" | "sent" | "drafts" | "junk" | "trash" | "archive" | null;
  hidden: boolean;
  /** Faux pour un dossier qui ne contient que d’autres dossiers. */
  selectable: boolean;
}

// L’API sert aujourd’hui un seul ordre et une liste entière.
export type Ordre = "date";
export type Filtre = "tous";

export interface Repere {
  lignes_chargees?: number;
  defilement: number;
  section: Section;
  ordre: Ordre;
  filtre: Filtre;
  fil?: string;
  ancre?: { fil: string; decalage: number };
  lecture?: { fil: string; section: Section; ordre: string[] };
}

function nouvelleVue(
  compte: number,
  vue: Vue,
  lancer: (
    type: TypeOperation,
    cibles: string[],
    destination?: number,
    vers?: DestinationTri,
    pile?: Pile,
  ) => Promise<string[]>,
  afficher: (base: Etat<PageFils>) => Etat<PageFils>,
  enPartance: () => Partance[],
  disque?: CacheDisque,
) {
  const retourBoite = repereOnglet(compte, vue);
  const repere: Repere = {
    defilement: 0,
    section: "nouveaux",
    ordre: "date",
    filtre: "tous",
    ...(retourBoite ?? disque?.prendre<Repere>("repere", vue)?.valeur),
  };
  const lire = (tranche?: Tranche) => lirePage(compte, vue, tranche);
  // La valeur est la fenêtre de toutes les pages chargées pour cette vue.
  const source = ressource(
    (connue?: PageFils) => relire(lire, connue),
    integrer,
    disque && {
      copie: disque.prendre<PageFils>("vue", vue),
      // La page a sa révision. Le flux confirme celle du compte après toutes les vues.
      sauver: (page) => disque.ecrire("vue", vue, page),
    },
  );
  const etat = () => afficher(source.etat());
  return {
    source,
    charger: source.charger,
    etat,
    repere,
    retourBoite,
    sauverRepere: () => {
      const page = source.etat();
      if (page.statut === "pret")
        repere.lignes_chargees =
          page.valeur.nouveaux.length + page.valeur.deja_vus.length;
      marquerRepere(compte, vue, repere);
      return disque?.ecrire("repere", vue, { ...repere });
    },
    selection: creerSelection(lancer),
    suite: creerSuite(source, lire),
    arrivees: creerArrivees(etat),
    enPartance,
  };
}
export type VueCourrier = ReturnType<typeof nouvelleVue> & {
  /** Première peinture en cours lors du retour à une liste en cache. */
  rendu?: Promise<void>;
};

// Le cache et les opérations de tri appartiennent à la session affichée. La lecture en
// série suit la préférence du compte ; `lectureEnSerie` l’impose, pour les tests.
export function creerCourrier(
  compte: number,
  lectureEnSerie = false,
  disque?: CacheDisque,
) {
  const vues = new Map<Vue, VueCourrier>();
  let active: VueCourrier | undefined;
  const [horsLigne, annoncer] = createSignal(false);
  const dossiers = ressource(lireDossiers);
  const reglages = creerReglagesRedaction();
  const preferences = creerPreferences();
  const trousseau = creerTrousseau(compte);
  const archives = creerArchives(dossiers);
  const arborescence = creerArborescence(dossiers);
  const tri = creerTri(compte, confirmer);
  const lectures = creerLectures(
    (lecture) => {
      for (const [vue, entree] of vues) {
        if (vue in lecture.non_lus)
          entree.source.corriger((page) =>
            appliquerLecture(page, vue, lecture),
          );
      }
    },
    disque,
    trousseau,
  );
  const confirmations = creerConfirmations();
  const operations = creerOperations(
    (operation, confirmees, revision) =>
      conclureOperation(vues, lectures, operation, confirmees, revision),
    undefined,
    disque,
    // Les lots et leurs nouvelles tentatives restent liés à la boîte de départ.
    (chemin, methode, corps, signal) =>
      request(chemin, methode, corps, signal, compte),
    // Le classement de cette boîte a déjà une bulle qui propose d’étendre la règle.
    (geste) =>
      geste.type === "changer_destination"
        ? undefined
        : confirmations.commencer(geste),
  );

  function estInbox(vue: Vue) {
    const liste = dossiers.etat();
    return (
      liste.statut === "pret" &&
      liste.valeur.some((d) => d.role === "inbox" && `dossier/${d.id}` === vue)
    );
  }
  function compteur() {
    const reception = vues.get("reception")?.source.etat();
    return reception?.statut === "pret"
      ? reception.valeur.expediteurs_en_attente
      : 0;
  }
  function afficher(vue: Vue, etat: Etat<PageFils>): Etat<PageFils> {
    const intentions = tri.intentions();
    // Les Favoris et les piles sont relus après la confirmation du tri.
    if (!intentions.length || vue === "favoris" || estPile(vue)) return etat;
    const inbox = estInbox(vue);
    const page =
      etat.statut === "pret"
        ? etat.valeur
        : amorcerVue(compte, vue, intentions, inbox, compteur());
    if (!page) return etat;
    const valeur = intentions.reduce(
      (p, i) => projeterTri(p, vue, i, inbox),
      page,
    );
    return {
      statut: "pret",
      valeur,
      perime: etat.statut === "pret" && etat.perime,
    };
  }
  function confirmer(intention: IntentionTri, revision: number) {
    const attente = compteur();
    if (intention.choix === "accepte") obtenirVue(intention.destination);
    for (const [vue, entree] of vues) {
      if (vue === "favoris" || estPile(vue)) {
        void entree.charger();
        continue;
      }
      const inbox = estInbox(vue);
      entree.source.corriger(
        (page) =>
          page.revision < revision
            ? projeterTri(page, vue, intention, inbox)
            : page,
        amorcerVue(compte, vue, [intention], inbox, attente),
      );
      if (
        inbox ||
        vue === intention.entree.destination ||
        vue === intention.destination
      )
        void entree.charger();
    }
  }
  function obtenirVue(vue: Vue) {
    let entree = vues.get(vue);
    if (!entree) {
      entree = nouvelleVue(
        compte,
        vue,
        (type, cibles, destination, vers, pile) =>
          operations.lancer({ type, vue, cibles, destination, vers, pile }),
        // Les actions en attente se superposent à la page servie.
        (etat) =>
          projeterAttentes(afficher(vue, etat), vue, operations.enAttente()),
        () => partances(operations.enAttente(), vue),
        disque,
      );
      vues.set(vue, entree);
    }
    return entree;
  }
  const rangements = creerRangements(
    dossiers,
    (vue) => obtenirVue(vue as Vue).selection,
  );
  const classement = creerClassement(
    (vue) => obtenirVue(vue as Vue).selection,
    tri,
  );
  return {
    compte,
    /** Clés OpenPGP de la boîte, gardées dans ce navigateur. */
    trousseau,
    dossiers,
    direct: () =>
      suivreVues(
        compte,
        vues,
        () => obtenirVue("reception"),
        lectures,
        tri,
        disque,
        () => active,
        () => operations.reprendre(rangements.reproposer),
        annoncer,
      ),
    horsLigne,
    afficherVue: (entree: VueCourrier) => {
      active = entree;
      return () => {
        if (active === entree) active = undefined;
      };
    },
    archives,
    arborescence,
    rangements,
    classement,
    confirmations,
    piles: creerPiles(operations),
    appliquerRecherche: operations.lancer,
    /** Sans vue, seule cette lettre est ciblée, même si le fil s’étoffe entre-temps. */
    deplacerLettre: (
      fil: string,
      lettre: string,
      type: "corbeille" | "vers_indesirables",
    ) => operations.lancer({ type, fil, cibles: [lettre] }),
    redactions: creerRedactions(undefined, undefined, disque, compte, () =>
      reglages.modele(),
    ),
    /** Identités et préférences de rédaction de la boîte. */
    reglages,
    /** Préférences du compte, et réglages de l’instance que l’appareil peut changer. */
    preferences,
    lectures,
    /** Après un départ, le fil suivant de la liste s’ouvre au lieu de la liste. */
    get lectureEnSerie() {
      return (
        lectureEnSerie ||
        (preferences.valeur()?.lecture_en_serie.valeur ?? false)
      );
    },
    tri,
    obtenirVue,
    chargerVue: (vue: Vue) => obtenirVue(vue).charger(),
  };
}

export type Courrier = ReturnType<typeof creerCourrier>;
