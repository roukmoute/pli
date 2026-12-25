import { rangFil } from "./projection-tri";
import type { BoiteReception, FilRecu, PageCommune } from "./reception-unifiee";

export interface Fenetre {
  boites: BoiteReception[];
  reponses?: PageCommune["reponses"];
  fils: FilRecu[];
  taille: number;
  capacite: number;
  total: number;
}

export interface Demande {
  revisions: Record<number, number>;
  borne: {
    date: number;
    ouverture?: number;
    compte: number;
    fil: string;
  } | null;
  capacite: number;
  ajout: number;
}

export interface Lot {
  boites: BoiteReception[];
  reponses?: PageCommune["reponses"];
  remplaces: number[];
  modifies: FilRecu[];
  retires: Record<number, string[]>;
  suivants: FilRecu[];
}

const cle = (compte: number, id: string) => `${compte}:${id}`;
// Les identifiants SQLite utilisent l’ordre binaire UTF-8, y compris pour un Message-ID international.
function comparerId(a: string, b: string) {
  const longueur = Math.min(a.length, b.length);
  for (let i = 0; i < longueur; i++) {
    const ecart = (b.codePointAt(i) ?? 0) - (a.codePointAt(i) ?? 0);
    if (ecart) return ecart;
  }
  return b.length - a.length;
}
function ordre(a: FilRecu, b: FilRecu) {
  return (
    rangFil(b) - rangFil(a) || b.compte - a.compte || comparerId(a.id, b.id)
  );
}

export function ouvrirFenetre(p: PageCommune): Fenetre {
  return {
    boites: p.boites,
    reponses: p.reponses,
    fils: [...p.nouveaux, ...p.deja_vus].sort(ordre),
    taille: p.taille,
    capacite: p.taille,
    total: p.total,
  };
}

export function demande(f: Fenetre, capacite: number, ajout: number): Demande {
  const fin = f.fils.at(-1);
  return {
    revisions: Object.fromEntries(f.boites.map((b) => [b.id, b.revision])),
    borne: fin
      ? {
          date: fin.date,
          ouverture: fin.ouverture,
          compte: fin.compte,
          fil: fin.id,
        }
      : null,
    capacite,
    ajout,
  };
}

export function appliquer(f: Fenetre, lot: Lot, capacite: number): Fenetre {
  const autorises = new Set(lot.boites.map((b) => b.id));
  for (const id of lot.remplaces) autorises.delete(id);
  const total = lot.boites.reduce((s, b) => s + b.total, 0);
  let fils = f.fils;
  if (
    lot.modifies.length ||
    lot.suivants.length ||
    Object.keys(lot.retires).length ||
    f.boites.some((b) => !autorises.has(b.id))
  ) {
    const presents = new Map(
      fils
        .filter((r) => autorises.has(r.compte))
        .map((r) => [cle(r.compte, r.id), r]),
    );
    for (const [compte, ids] of Object.entries(lot.retires))
      for (const id of ids) presents.delete(cle(Number(compte), id));
    for (const r of [...lot.modifies, ...lot.suivants])
      presents.set(cle(r.compte, r.id), r);
    fils = [...presents.values()].sort(ordre).slice(0, capacite);
  }
  return {
    ...f,
    boites: lot.boites,
    reponses: lot.reponses,
    total,
    fils,
    capacite,
  };
}
