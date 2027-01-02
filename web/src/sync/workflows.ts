import {
  createContext,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
} from "solid-js";
import type { CleLibelle } from "../i18n";
import { requeteDe } from "./api";
import type { Confirmations } from "./confirmations";
import type { BoiteLiee } from "./session";

export interface Etape {
  id: number;
  nom: string;
  fils: string[];
}
export interface Workflow {
  id: number;
  nom: string;
  etapes: Etape[];
}
export interface Carte {
  fil: string;
  objet: string;
  nom: string | null;
  nombre: number;
}
export interface Cible {
  compte: number;
  fils: string[];
  terminer?: () => void;
}

type Geste =
  | { action: "creer"; nom: string; fils?: string[] }
  | { action: "renommer" | "ajouter_etape"; workflow: number; nom: string }
  | { action: "supprimer"; workflow: number }
  | { action: "renommer_etape"; etape: number; nom: string }
  | { action: "supprimer_etape"; etape: number }
  | { action: "classer"; etape: number; fils: string[] }
  | { action: "retirer"; workflow: number; fil: string };

interface Catalogue {
  liste: Workflow[];
  erreur?: boolean;
}

export function creerWorkflows(
  active: BoiteLiee,
  liees: () => BoiteLiee[] | null | undefined,
  preparer: Confirmations["preparer"],
  api = requeteDe,
) {
  const [catalogues, publier] = createSignal<Record<number, Catalogue>>({});
  const [selection, choisir] = createSignal<Cible>();
  const [occupe, attendre] = createSignal(false);
  const [echec, signaler] = createSignal(false);
  const lectures = new Map<number, AbortController>();
  const fin = new AbortController();
  const boites = createMemo(() => liees() ?? [active]);
  const liste = createMemo(() =>
    boites().map((boite) => ({
      boite,
      catalogue: catalogues()[boite.id],
    })),
  );
  // Index commun à la Réception, à la recherche et au fil, sans requête par ligne.
  const index = createMemo(() => {
    const parFil = new Map<string, { workflow: Workflow; etape: Etape }[]>();
    for (const { boite, catalogue } of liste()) {
      for (const workflow of catalogue?.liste ?? []) {
        for (const etape of workflow.etapes) {
          for (const fil of etape.fils) {
            const cle = `${boite.id}:${fil}`;
            const liens = parFil.get(cle) ?? [];
            liens.push({ workflow, etape });
            parFil.set(cle, liens);
          }
        }
      }
    }
    return parFil;
  });
  async function relire(compte: number) {
    lectures.get(compte)?.abort();
    const controle = new AbortController();
    lectures.set(compte, controle);
    try {
      const rep = await api(compte)(
        "/workflows",
        "GET",
        undefined,
        controle.signal,
      );
      const resultat: Workflow[] = await rep.json();
      if (!Array.isArray(resultat)) throw new Error();
      if (!controle.signal.aborted)
        publier((avant) => ({ ...avant, [compte]: { liste: resultat } }));
    } catch {
      if (!controle.signal.aborted)
        publier((avant) => ({
          ...avant,
          [compte]: { liste: avant[compte]?.liste ?? [], erreur: true },
        }));
    }
  }

  createEffect(liees, (comptes) => {
    if (comptes === undefined) return;
    const visibles = comptes ?? [active];
    for (const [id, controle] of lectures) {
      if (!visibles.some((b) => b.id === id)) {
        controle.abort();
        lectures.delete(id);
        publier((avant) => {
          const copie = { ...avant };
          delete copie[id];
          return copie;
        });
      }
    }
    for (const boite of visibles) void relire(boite.id);
  });
  onCleanup(() => {
    fin.abort();
    for (const controle of lectures.values()) controle.abort();
  });

  function accessible(compte: number) {
    return !fin.signal.aborted && boites().some((b) => b.id === compte);
  }
  async function agir(compte: number, geste: Geste, avis: CleLibelle) {
    if (occupe()) return;
    const confirmer = preparer();
    attendre(true);
    signaler(false);
    try {
      const rep = await api(compte)("/workflows", "POST", geste, fin.signal);
      const resultat: Workflow[] = await rep.json();
      if (!accessible(compte)) return;
      // Une lecture lancée avant cette modification ne doit pas l'annuler.
      lectures.get(compte)?.abort();
      publier((avant) => ({ ...avant, [compte]: { liste: resultat } }));
      confirmer({ avis });
      return resultat;
    } catch {
      if (!accessible(compte)) return;
      signaler(true);
      confirmer({ avis: "workflowError" });
      void relire(compte);
    } finally {
      attendre(false);
    }
  }

  return {
    compte: active.id,
    liste,
    index,
    selection,
    choisir,
    occupe,
    echec,
    agir,
    relire,
  };
}
export type Suivi = ReturnType<typeof creerWorkflows>;
export const Workflows = createContext<Suivi | null>(null);
