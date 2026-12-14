import { createSignal } from "solid-js";
import { request } from "./api";
import type { PieceJointe } from "./brouillons-api";

/** Le kDrive lié à la boîte, et ce qu’en dit le service à l’instant de la lecture. */
export interface LiaisonKdrive {
  drive: number;
  nom: string;
  /** Date de la liaison, en secondes depuis l’époque Unix. */
  lie_a: number;
  etat: "pret" | "revoque" | "introuvable" | "indisponible";
}

/** kDrive permis ou non par l’administration, et le kDrive lié, s’il y en a un. */
export interface EtatKdrive {
  active: boolean;
  liaison: LiaisonKdrive | null;
}

/** Un dossier ou un fichier du kDrive. */
export interface ElementKdrive {
  id: number;
  nom: string;
  dossier: boolean;
  taille: number | null;
  media: string | null;
  /** Signalé par l’antivirus d’Infomaniak : il ne se joint pas. */
  signale: boolean;
}

/** Une page d’un dossier, et le curseur de la suivante. */
export interface PageKdrive {
  elements: ElementKdrive[];
  suite: string | null;
}

const ETATS = new Set(["pret", "revoque", "introuvable", "indisponible"]);

function estLiaison(valeur: unknown): valeur is LiaisonKdrive {
  if (typeof valeur !== "object" || valeur === null) return false;
  const l = valeur as Record<string, unknown>;
  return (
    typeof l.drive === "number" &&
    typeof l.nom === "string" &&
    typeof l.lie_a === "number" &&
    typeof l.etat === "string" &&
    ETATS.has(l.etat)
  );
}

function estEtat(corps: unknown): corps is EtatKdrive {
  if (typeof corps !== "object" || corps === null) return false;
  const e = corps as Record<string, unknown>;
  return (
    typeof e.active === "boolean" &&
    (e.liaison === null || estLiaison(e.liaison))
  );
}

function estElement(valeur: unknown): valeur is ElementKdrive {
  if (typeof valeur !== "object" || valeur === null) return false;
  const e = valeur as Record<string, unknown>;
  return (
    typeof e.id === "number" &&
    typeof e.nom === "string" &&
    typeof e.dossier === "boolean" &&
    typeof e.signale === "boolean" &&
    (e.taille === null || typeof e.taille === "number") &&
    (e.media === null || typeof e.media === "string")
  );
}

function estPage(corps: unknown): corps is PageKdrive {
  if (typeof corps !== "object" || corps === null) return false;
  const p = corps as Record<string, unknown>;
  return (
    Array.isArray(p.elements) &&
    p.elements.every(estElement) &&
    (p.suite === null || typeof p.suite === "string")
  );
}

async function lu<T>(
  reponse: Response,
  valable: (corps: unknown) => corps is T,
) {
  const corps: unknown = await reponse.json();
  if (!valable(corps)) throw new Error("Réponse kDrive inattendue.");
  return corps;
}

export async function lireKdrive(): Promise<EtatKdrive> {
  return lu(await request("/kdrive"), estEtat);
}

/** Lie la boîte au kDrive que ce jeton ouvre. */
export async function lierKdrive(
  jeton: string,
  drive: number,
): Promise<EtatKdrive> {
  const reponse = await request("/kdrive", "PUT", {
    token: jeton,
    drive_id: drive,
  });
  return lu(reponse, estEtat);
}

export async function delierKdrive(): Promise<EtatKdrive> {
  return lu(await request("/kdrive", "DELETE"), estEtat);
}

/** Une page d’un dossier du kDrive lié ; la racine a l’identifiant 1. */
export async function parcourirKdrive(
  dossier: number,
  curseur?: string,
): Promise<PageKdrive> {
  const parametres = new URLSearchParams({ dossier: String(dossier) });
  if (curseur) parametres.set("curseur", curseur);
  return lu(await request(`/kdrive/files?${parametres}`), estPage);
}

/** Joint au brouillon une copie figée d’un fichier du kDrive lié. */
export async function joindreDepuisKdrive(
  brouillon: string,
  piece: string,
  fichier: number,
): Promise<PieceJointe> {
  const reponse = await request(
    `/drafts/${encodeURIComponent(brouillon)}/attachments/kdrive`,
    "POST",
    { piece, fichier },
  );
  return reponse.json();
}

export const kdrive = {
  lire: lireKdrive,
  lier: lierKdrive,
  delier: delierKdrive,
  parcourir: parcourirKdrive,
};
export type AccesKdrive = typeof kdrive;

/**
 * kDrive pour la boîte : son état, lu à la demande, que la liaison et la déliaison
 * remplacent. Un échec de lecture laisse l’état indéfini et se rend à l’appelant.
 */
export function creerKdrive(acces: AccesKdrive = kdrive) {
  const [etat, poser] = createSignal<EtatKdrive>();
  return {
    etat,
    acces,
    async charger() {
      poser(await acces.lire());
    },
    async lier(jeton: string, drive: number) {
      poser(await acces.lier(jeton, drive));
    },
    async delier() {
      poser(await acces.delier());
    },
  };
}
export type Kdrive = ReturnType<typeof creerKdrive>;
