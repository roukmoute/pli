import { createSignal } from "solid-js";
import { ApiError, request } from "./api";
import { ecouterCompte } from "./evenements";
import { RETRAIT } from "./onglet";
import type { Fil } from "./vues";

export interface BoiteReception {
  id: number;
  adresse: string;
  etiquette: { nom: string; couleur: number };
  revision: number;
  total: number;
  en_attente: number;
}
export type FilRecu = Fil & { compte: number };
export interface PageCommune {
  boites: BoiteReception[];
  nouveaux: FilRecu[];
  deja_vus: FilRecu[];
  total: number;
  curseur_suivant: string | null;
}

async function lire(
  curseur: string | null,
  signal: AbortSignal,
): Promise<PageCommune> {
  const params = new URLSearchParams({ unifiee: "1" });
  if (curseur) params.set("curseur", curseur);
  const res = await request(
    `/views/reception?${params}`,
    "GET",
    undefined,
    signal,
  );
  return res.json();
}

/** Une révision est comparable uniquement à celle de sa propre boîte. */
function suivreBoites(
  ecouter: typeof ecouterCompte,
  pages: () => PageCommune[],
  actualiser: () => Promise<void>,
) {
  const flux = new Map<number, () => void>();
  return function abonner(boites: BoiteReception[]) {
    const ids = new Set(boites.map((b) => b.id));
    for (const [id, fermer] of flux) {
      if (!ids.has(id)) {
        fermer();
        flux.delete(id);
      }
    }
    for (const b of boites) {
      if (flux.has(b.id)) continue;
      flux.set(
        b.id,
        ecouter(
          b.id,
          (revision) => {
            const connue = pages()[0]?.boites.find((x) => x.id === b.id);
            if (
              revision === undefined ||
              (connue && revision > connue.revision)
            )
              void actualiser();
          },
          (horsLigne) => {
            if (horsLigne) void actualiser();
          },
        ),
      );
    }
  };
}

export function creerReceptionCommune(charger = lire, ecouter = ecouterCompte) {
  const [pages, publier] = createSignal<PageCommune[]>([]);
  const [occupe, occuper] = createSignal(false);
  const [echec, signaler] = createSignal(false);
  const abonner = suivreBoites(ecouter, pages, actualiser);
  const controle = new AbortController();
  let enVol: Promise<void> | undefined;
  let relire: boolean;
  let generation = {};

  async function parcourir(suite: boolean) {
    const tour = generation;
    const precedentes = pages();
    const resultat = suite ? [...precedentes] : [];
    do {
      const curseur = resultat.at(-1)?.curseur_suivant ?? null;
      if (resultat.length && !curseur) break;
      const page = await charger(curseur, controle.signal).catch((cause) => {
        if (tour === generation) throw cause;
      });
      if (!page || tour !== generation) return;
      resultat.push(page);
      if (resultat.length === 1) {
        // Une boîte retirée disparaît dès la première réponse autorisée.
        const [premiere] = precedentes;
        const ids = premiere?.boites.map((b) => b.id).join(",");
        if (ids !== page.boites.map((b) => b.id).join(",")) publier([page]);
        abonner(page.boites);
      }
    } while (!suite && resultat.length < precedentes.length);
    publier(resultat);
  }

  async function cycle(suite: boolean) {
    occuper(true);
    try {
      do {
        relire = false;
        await parcourir(suite);
        signaler(false);
        suite = false;
      } while (relire);
    } catch (e) {
      if (e instanceof ApiError && [400, 401, 403].includes(e.status)) {
        publier([]);
        abonner([]);
        signaler(true);
        if (e.status === 400) {
          try {
            await parcourir(false);
            signaler(false);
          } catch {
            /* Réessayer relit la première page. */
          }
        }
      } else signaler(true);
    } finally {
      occuper(false);
      enVol = undefined;
    }
  }

  function actualiser() {
    relire = true;
    enVol ??= cycle(false);
    return enVol;
  }
  function suivante() {
    if (pages().at(-1)?.curseur_suivant) enVol ??= cycle(true);
    return enVol;
  }
  function stockage(e: StorageEvent) {
    if (e.key === RETRAIT && e.newValue) {
      generation = {};
      publier([]);
      abonner([]);
      void actualiser();
    }
  }
  function demarrer() {
    void actualiser();
    window.addEventListener("focus", actualiser);
    window.addEventListener("online", actualiser);
    window.addEventListener("storage", stockage);
    return () => {
      generation = {};
      relire = false;
      controle.abort();
      abonner([]);
      window.removeEventListener("focus", actualiser);
      window.removeEventListener("online", actualiser);
      window.removeEventListener("storage", stockage);
    };
  }
  return {
    pages,
    occupe,
    echec,
    suivante,
    actualiser,
    demarrer,
    position: { haut: 0 },
  };
}
