import { creerArborescence } from "./arborescence";
import { creerArchives } from "./archives";
import type { CacheDisque } from "./cache";
import { creerClassement } from "./classement";
import { type Partance, partances } from "./departs";
import { conclureOperation, projeterAttentes } from "./effets";
import {
  appliquerChangements,
  ecouterCompte,
  lireChangements,
} from "./evenements";
import { creerArrivees, creerSuite, integrer, relire } from "./fenetre";
import { appliquerLecture, creerLectures } from "./lecture";
import { creerOperations, type TypeOperation } from "./operations";
import { lireDossiers, lirePage, type Tranche } from "./pages-api";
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
  | `dossier/${number}`;
export type Section = "nouveaux" | "deja_vus";

export interface Fil {
  id: string;
  objet: string;
  expediteur: { nom: string | null; adresse: string | null };
  extrait: string;
  date: number;
  nombre_messages: number;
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

export interface PageFils {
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
  ) => Promise<string[]>,
  afficher: (base: Etat<PageFils>) => Etat<PageFils>,
  enPartance: () => Partance[],
  disque?: CacheDisque,
) {
  const repere: Repere = {
    defilement: 0,
    section: "nouveaux",
    ordre: "date",
    filtre: "tous",
    ...disque?.prendre<Repere>("repere", vue)?.valeur,
  };
  const lire = (tranche?: Tranche) => lirePage(compte, vue, tranche);
  // La valeur est la fenêtre de toutes les pages chargées pour cette vue.
  const source = ressource(
    (connue?: PageFils) => relire(lire, connue),
    integrer,
    disque && {
      copie: disque.prendre<PageFils>("vue", vue),
      sauver: (page) => {
        disque.ecrire("vue", vue, page);
        if (
          (disque.prendre<number>("revision", "compte")?.valeur ?? -1) <
          page.revision
        )
          disque.ecrire("revision", "compte", page.revision);
      },
    },
  );
  const etat = () => afficher(source.etat());
  return {
    source,
    charger: source.charger,
    etat,
    repere,
    sauverRepere: () => disque?.ecrire("repere", vue, { ...repere }),
    selection: creerSelection(lancer),
    suite: creerSuite(source, lire),
    arrivees: creerArrivees(etat),
    enPartance,
  };
}
export type VueCourrier = ReturnType<typeof nouvelleVue>;

// Le cache et les opérations de tri appartiennent à la session affichée.
// La lecture en série attend son réglage : elle reste éteinte par défaut.
export function creerCourrier(
  compte: number,
  lectureEnSerie = false,
  disque?: CacheDisque,
) {
  const vues = new Map<Vue, ReturnType<typeof nouvelleVue>>();
  const dossiers = ressource(lireDossiers);
  const archives = creerArchives(dossiers);
  const arborescence = creerArborescence(dossiers);
  const tri = creerTri(compte, confirmer);
  const lectures = creerLectures((lecture) => {
    for (const [vue, entree] of vues) {
      if (vue in lecture.non_lus)
        entree.source.corriger((page) => appliquerLecture(page, vue, lecture));
    }
  }, disque);
  const operations = creerOperations((operation, confirmees, revision) =>
    conclureOperation(vues, lectures, operation, confirmees, revision),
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
    // Les Favoris ne suivent pas le tri par projection : ils se relisent après la décision.
    if (!intentions.length || vue === "favoris") return etat;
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
      if (vue === "favoris") {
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
        (type, cibles, destination, vers) =>
          operations.lancer({ type, vue, cibles, destination, vers }),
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
  function direct() {
    let ouverte = true;
    let tache: Promise<void> | undefined;
    let annoncee = -1;
    async function relever() {
      const reception = obtenirVue("reception");
      if (!reception.source.valeur()) await reception.charger();
      if (!ouverte) return;
      const revisions = [...vues.values()].flatMap((v) => {
        const p = v.source.valeur();
        return p ? [p.revision] : [];
      });
      if (!revisions.length) return;
      const depuis = Math.min(...revisions);
      if (annoncee === depuis) return;
      const lot = await lireChangements(compte, depuis);
      if (!ouverte) return;
      for (const [vue, entree] of vues) {
        const page = entree.source.valeur();
        if (page && page.revision < lot.revision)
          entree.source.corriger((p) => appliquerChangements(p, vue, lot));
      }
      const ids = new Set(
        Object.values(lot.vues).flatMap((d) => [
          ...d.modifies.map((f) => f.id),
          ...d.retires,
        ]),
      );
      void lectures.actualiserFils([...ids]);
      if (lot.vues.tri) {
        for (const catalogue of [tri.attente, tri.historique])
          if (catalogue.valeur()) void catalogue.recharger();
      }
    }
    function recevoir(revision?: number) {
      annoncee = revision ?? -1;
      if (tache) return;
      const initiale = annoncee;
      tache = relever()
        .catch(() => {})
        .finally(() => {
          tache = undefined;
          if (ouverte && annoncee !== initiale) recevoir(annoncee);
        });
    }
    const arreter = ecouterCompte(compte, recevoir);
    return () => {
      ouverte = false;
      arreter();
    };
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
    dossiers,
    direct,
    archives,
    arborescence,
    rangements,
    classement,
    redactions: creerRedactions(),
    lectures,
    lectureEnSerie,
    tri,
    obtenirVue,
    chargerVue: (vue: Vue) => obtenirVue(vue).charger(),
  };
}

export type Courrier = ReturnType<typeof creerCourrier>;
