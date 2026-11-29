import { request } from "./api";
import { filsDe, fusionnerFils } from "./fenetre";
import type { Lectures } from "./lecture";
import { comparerFils } from "./projection-tri";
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

/** Un seul onglet tient le verrou et lit le flux. Les suivants attendent son départ. */
export function ecouterCompte(
  compte: number,
  actualiser: (revision?: number) => void,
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
  };
  const controle = new AbortController();
  void navigator.locks
    .request(nom, { signal: controle.signal }, async () => {
      if (controle.signal.aborted) return;
      const source = new EventSource(`/api/v1/events?compte=${compte}`);
      source.addEventListener("revision", (e) => {
        let data: unknown;
        try {
          data = JSON.parse(e.data);
        } catch {
          return;
        }
        if (annonce(data, compte)) {
          actualiser(data.revision);
          canal.postMessage({ compte, revision: data.revision });
        }
      });
      await new Promise<void>((resolve) =>
        controle.signal.addEventListener("abort", () => resolve()),
      );
      source.close();
    })
    .catch(() => {});
  return () => {
    controle.abort();
    canal.close();
  };
}

export function suivreVues(
  compte: number,
  vues: Map<Vue, VueCourrier>,
  reception: () => VueCourrier,
  lectures: Lectures,
  tri: Tri,
) {
  let ouverte = true;
  let tache: Promise<void> | undefined;
  let annoncee: number | undefined;
  async function relever() {
    const entree = reception();
    if (!entree.source.valeur()) await entree.charger();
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
    const imports: Promise<void>[] = [];
    for (const [vue, entree] of vues) {
      const page = entree.source.valeur();
      if (!page || page.revision >= lot.revision) continue;
      // Un import en cours ne connaît pas encore sa borne de pagination.
      if (page.couverture.import_en_cours) imports.push(entree.charger());
      else entree.source.corriger((p) => appliquerChangements(p, vue, lot));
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
    await Promise.all(imports);
  }
  function recevoir(revision?: number) {
    annoncee = revision;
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
