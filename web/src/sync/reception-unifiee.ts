import { createSignal } from "solid-js";
import { alerter } from "./alertes";
import { ApiError, request } from "./api";
import { ecouterCompte } from "./evenements";
import {
  appliquer,
  type Demande,
  demande,
  type Fenetre,
  type Lot,
  ouvrirFenetre,
} from "./fenetre-unifiee";
import { RETRAIT } from "./onglet";
import type { ApercuReponses, Fil } from "./vues";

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
  reponses?: ApercuReponses;
  taille: number;
  boites: BoiteReception[];
  nouveaux: FilRecu[];
  deja_vus: FilRecu[];
  total: number;
  curseur_suivant: string | null;
}

/** Listes que la session réunit pour toutes ses boîtes. */
export type VueReunie =
  | "reception"
  | "flux"
  | "justificatifs"
  | "repondre_plus_tard"
  | "de_cote";

function lecteur(vue: VueReunie) {
  return async (signal: AbortSignal): Promise<PageCommune> =>
    (await request(`/views/${vue}?unifiee=1`, "GET", undefined, signal)).json();
}

function suiveur(vue: VueReunie) {
  return async (d: Demande, signal: AbortSignal): Promise<Lot> =>
    (await request(`/views/${vue}/changements`, "POST", d, signal)).json();
}

const lire = lecteur("reception");
const changements = suiveur("reception");

/** Une révision est comparable uniquement à celle de sa propre boîte. */
function suivreBoites(
  ecouter: typeof ecouterCompte,
  fenetre: () => Fenetre | undefined,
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
            const connue = fenetre()?.boites.find((x) => x.id === b.id);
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

export function creerReceptionCommune(
  charger = lire,
  ecouter = ecouterCompte,
  suivre = changements,
) {
  const [fenetre, publier] = createSignal<Fenetre>();
  const [occupe, occuper] = createSignal(false);
  const [echec, signaler] = createSignal(false);
  const abonner = suivreBoites(ecouter, fenetre, actualiser);
  const controle = new AbortController();
  let enVol: Promise<void> | undefined;
  type Lecture = "changements" | "suite";
  let prochaine: Lecture | undefined;
  let courante: Lecture | undefined;
  let generation = {};

  async function parcourir(suite: boolean, tour: object) {
    let f = fenetre();
    if (!f) {
      const page = await charger(controle.signal);
      if (tour !== generation) return;
      f = ouvrirFenetre(page);
      publier(f);
      abonner(f.boites);
      return;
    }
    const capacite = suite ? f.capacite + f.taille : f.capacite;
    let ajout = suite || !f.fils.length ? f.taille : 0;
    do {
      const lot = await suivre(demande(f, capacite, ajout), controle.signal);
      if (tour !== generation) return;
      for (const fil of lot.modifies) alerter(fil.compte, fil);
      f = appliquer(f, lot, capacite);
      publier(f);
      abonner(f.boites);
      // Après un retrait, seul le nombre de places libres est demandé au-delà du dernier fil visible.
      ajout = Math.min(f.taille, Math.min(capacite, f.total) - f.fils.length);
    } while (ajout > 0);
  }

  async function cycle() {
    occuper(true);
    try {
      while (prochaine) {
        courante = prochaine;
        prochaine = undefined;
        const tour = generation;
        try {
          await parcourir(courante === "suite", tour);
          if (tour === generation) signaler(false);
        } catch (e) {
          if (tour === generation) {
            if (e instanceof ApiError && [401, 403].includes(e.status)) {
              publier(undefined);
              abonner([]);
            }
            signaler(true);
          }
        }
      }
    } finally {
      courante = undefined;
      occuper(false);
      enVol = undefined;
    }
  }

  function actualiser() {
    prochaine ??= "changements";
    enVol ??= cycle();
    return enVol;
  }
  function suivante() {
    if (reste() && courante !== "suite") {
      prochaine = "suite";
      enVol ??= cycle();
    }
    return enVol;
  }
  function reste() {
    const f = fenetre();
    return !!f && f.fils.length < f.total;
  }
  function stockage(e: StorageEvent) {
    if (e.key === RETRAIT && e.newValue) {
      generation = {};
      prochaine = undefined;
      publier(undefined);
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
      prochaine = undefined;
      controle.abort();
      abonner([]);
      window.removeEventListener("focus", actualiser);
      window.removeEventListener("online", actualiser);
      window.removeEventListener("storage", stockage);
    };
  }
  return {
    fenetre,
    reste,
    occupe,
    echec,
    suivante,
    actualiser,
    demarrer,
    position: { haut: 0 },
  };
}

/** Une vue de liste réunie pour toutes les boîtes de la session, suivie comme la Réception. */
export function creerListeCommune(vue: VueReunie, ecouter = ecouterCompte) {
  return creerReceptionCommune(lecteur(vue), ecouter, suiveur(vue));
}
export type ListeCommune = ReturnType<typeof creerListeCommune>;
