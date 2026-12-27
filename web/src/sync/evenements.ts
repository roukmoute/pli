import { alerter } from "./alertes";
import { request } from "./api";
import type { CacheDisque } from "./cache";
import { filsDe, fusionnerFils } from "./fenetre";
import type { Lectures } from "./lecture";
import { comparerFils } from "./projection-tri";
import { creerRattrapage, delaiReconnexion } from "./rattrapage";
import type { Tri } from "./tri";
import type { Fil, PageFils, Vue, VueCourrier } from "./vues";

interface Delta {
  modifies: Fil[];
  retires: string[];
}
export interface Changements {
  compte: number;
  depuis: number;
  revision: number;
  revision_tri: number;
  compteurs: PageFils["compteurs"];
  expediteurs_en_attente: number;
  totaux: Record<string, number>;
  reponses?: PageFils["reponses"];
  vues: Record<string, Delta>;
}

/** Une photographie de compteurs et des lignes touchées dans la fenêtre déjà lue. */
export function appliquerChangements(
  page: PageFils,
  vue: string,
  lot: Changements,
): PageFils {
  if (
    page.compte !== lot.compte ||
    page.revision >= lot.revision ||
    page.revision < lot.depuis
  )
    return page;
  const delta = lot.vues[vue];
  const existants = fusionnerFils(filsDe(page));
  const fin = page.curseur_suivant ? existants.at(-1) : undefined;
  const ids = new Set(existants.map((f) => f.id));
  const gardes = new Map(existants.map((f) => [f.id, f]));
  if (delta) {
    for (const id of delta.retires) gardes.delete(id);
    for (const fil of delta.modifies) {
      if (!fin || ids.has(fil.id) || comparerFils(fil, fin) < 0)
        gardes.set(fil.id, fil);
    }
  }
  const lignes = [...gardes.values()].sort(comparerFils);
  return {
    ...page,
    revision: lot.revision,
    compteurs: lot.compteurs,
    ...(vue === "reception" && {
      reponses: lot.reponses,
      piles: {
        repondre_plus_tard: lot.totaux.repondre_plus_tard ?? 0,
        de_cote: lot.totaux.de_cote ?? 0,
      },
    }),
    expediteurs_en_attente: lot.expediteurs_en_attente,
    total: lot.totaux[vue] ?? 0,
    nouveaux: lignes.filter((f) => f.non_lu),
    deja_vus: lignes.filter((f) => !f.non_lu),
  };
}

export async function lireChangements(
  compte: number,
  depuis: number,
): Promise<Changements> {
  const res = await request(`/changes?depuis=${depuis}&compte=${compte}`);
  const lot: Changements = await res.json();
  if (
    lot.compte !== compte ||
    lot.depuis !== depuis ||
    !Number.isSafeInteger(lot.revision) ||
    lot.revision < depuis
  )
    throw Error("Réponse de synchronisation incohérente.");
  return lot;
}

interface Annonce {
  compte: number;
  revision: number;
}

function annonce(valeur: unknown, compte: number): valeur is Annonce {
  if (typeof valeur !== "object" || valeur === null) return false;
  return (
    "compte" in valeur &&
    valeur.compte === compte &&
    "revision" in valeur &&
    typeof valeur.revision === "number" &&
    Number.isSafeInteger(valeur.revision) &&
    valeur.revision >= 0
  );
}

/** Le titulaire du verrou maintient la connexion, y compris après une coupure. */
function relier(
  compte: number,
  canal: BroadcastChannel,
  actualiser: (n?: number) => void,
  etat: (horsLigne: boolean) => void,
) {
  let source: EventSource | undefined,
    minuterie: number | undefined,
    essai = 0;
  function connexion(horsLigne: boolean) {
    etat(horsLigne);
    canal.postMessage({ compte, horsLigne });
  }
  function ouvrir() {
    const courante = new EventSource(`/api/v1/events?compte=${compte}`);
    source = courante;
    courante.addEventListener("open", () => {
      if (courante === source) {
        connexion(false);
        actualiser();
      }
    });
    courante.addEventListener("revision", (e) => {
      if (courante !== source) return;
      let donnee: unknown;
      try {
        donnee = JSON.parse(e.data);
      } catch {
        return;
      }
      if (annonce(donnee, compte)) {
        essai = 0;
        actualiser(donnee.revision);
        canal.postMessage({ compte, revision: donnee.revision });
      }
    });
    courante.onerror = () => {
      if (courante !== source) return;
      source = undefined;
      courante.close();
      connexion(true);
      minuterie = window.setTimeout(ouvrir, delaiReconnexion(essai++));
    };
  }
  ouvrir();
  return () => {
    window.clearTimeout(minuterie);
    source?.close();
    source = undefined;
  };
}

/** Un seul onglet tient le verrou. Les suivants attendent son départ. */
export function ecouterCompte(
  compte: number,
  actualiser: (revision?: number) => void,
  etat: (horsLigne: boolean) => void = () => {},
) {
  if (typeof EventSource === "undefined") return () => {};
  if (typeof BroadcastChannel === "undefined" || !navigator.locks) {
    const t = window.setInterval(() => actualiser(), 5000);
    return () => window.clearInterval(t);
  }
  const nom = `pli-evenements-${compte}`;
  const canal = new BroadcastChannel(nom);
  canal.onmessage = (e) => {
    if (annonce(e.data, compte)) actualiser(e.data.revision);
    else if (
      e.data?.compte === compte &&
      typeof e.data.horsLigne === "boolean"
    ) {
      etat(e.data.horsLigne);
      if (!e.data.horsLigne) actualiser();
    }
  };
  let controle: AbortController | undefined;
  function briguer() {
    if (controle) return;
    const c = new AbortController();
    controle = c;
    void navigator.locks
      .request(nom, { signal: c.signal }, async () => {
        if (c.signal.aborted) return;
        const fermer = relier(compte, canal, actualiser, etat);
        await new Promise<void>((r) =>
          c.signal.addEventListener("abort", () => r()),
        );
        fermer();
      })
      .catch(() => {});
  }
  function quitter() {
    controle?.abort();
    controle = undefined;
  }
  const enLigne = () => actualiser(),
    horsLigne = () => etat(true);
  window.addEventListener("pagehide", quitter);
  window.addEventListener("pageshow", briguer);
  window.addEventListener("online", enLigne);
  window.addEventListener("offline", horsLigne);
  briguer();
  return () => {
    quitter();
    canal.close();
    window.removeEventListener("pagehide", quitter);
    window.removeEventListener("pageshow", briguer);
    window.removeEventListener("online", enLigne);
    window.removeEventListener("offline", horsLigne);
  };
}

async function premiereRevision(
  boite: VueCourrier,
  vues: Map<Vue, VueCourrier>,
  disque?: CacheDisque,
) {
  if (!boite.source.valeur()) await boite.charger();
  const revisions =
    disque?.toutes<PageFils>("vue").map(([, p]) => p.revision) ?? [];
  const derniere = disque?.prendre<number>("revision", "compte")?.valeur;
  if (derniere !== undefined) revisions.push(derniere);
  for (const entree of vues.values()) {
    const p = entree.source.valeur();
    if (p) revisions.push(p.revision);
  }
  if (!revisions.length) throw Error("Réception indisponible.");
  return Math.min(...revisions);
}

function actualiserDisque(lot: Changements, disque: CacheDisque) {
  for (const [vue, p] of disque.toutes<PageFils>("vue")) {
    if (p.revision >= lot.revision) continue;
    if (p.revision < lot.depuis || p.couverture.import_en_cours)
      disque.retirer("vue", vue);
    else disque.ecrire("vue", vue, appliquerChangements(p, vue, lot));
  }
}

async function relireVue(entree: VueCourrier, revision: number) {
  await entree.source.recharger();
  const page = entree.source.valeur();
  if (!page || page.revision < revision)
    throw Error("La nouvelle page de courrier est indisponible.");
}

async function actualiserVues(lot: Changements, vues: Map<Vue, VueCourrier>) {
  const relectures: Promise<void>[] = [];
  for (const [vue, entree] of vues) {
    const page = entree.source.valeur();
    if (!page || page.revision >= lot.revision) continue;
    if (page.revision < lot.depuis || page.couverture.import_en_cours)
      relectures.push(relireVue(entree, lot.revision));
    else entree.source.corriger((p) => appliquerChangements(p, vue, lot));
  }
  await Promise.all(relectures);
}

async function nouvelInstantane(
  entree: VueCourrier,
  vues: Map<Vue, VueCourrier>,
  lectures: Lectures,
  disque?: CacheDisque,
) {
  disque?.oublierLectures();
  for (const v of vues.values()) v.source.invalider();
  lectures.invalider();
  await entree.charger();
  const page = entree.source.valeur();
  if (!page) throw Error("Instantané indisponible.");
  return page.revision;
}

export function suivreVues(
  compte: number,
  vues: Map<Vue, VueCourrier>,
  reception: () => VueCourrier,
  lectures: Lectures,
  tri: Tri,
  disque: CacheDisque | undefined,
  active: () => VueCourrier | undefined,
  reprendre: () => void,
  horsLigne: (etat: boolean) => void,
) {
  const suivi = creerRattrapage({
    depart: () => premiereRevision(reception(), vues, disque),
    rendu: () => active()?.rendu,
    appliquer: (lot) => {
      for (const delta of Object.values(lot.vues))
        for (const fil of delta.modifies) alerter(compte, fil);
      if (disque) actualiserDisque(lot, disque);
      const relectures = actualiserVues(lot, vues);
      const touches = Object.values(lot.vues).flatMap((d) => [
        ...d.modifies.map((f) => f.id),
        ...d.retires,
      ]);
      void lectures.actualiserFils([...new Set(touches)], lot);
      if (lot.vues.tri)
        for (const c of [tri.attente, tri.historique])
          if (c.valeur()) void c.recharger();
      return relectures;
    },
    instantane: () =>
      nouvelInstantane(active() ?? reception(), vues, lectures, disque),
    changements: (d) => lireChangements(compte, d),
    confirmer: (r) => {
      disque?.ecrire("revision", "compte", r);
      reprendre();
    },
    horsLigne,
  });
  const arreter = ecouterCompte(compte, suivi.recevoir, horsLigne);
  if (typeof EventSource !== "undefined") void suivi.recevoir();
  return () => {
    suivi.fermer();
    arreter();
  };
}
