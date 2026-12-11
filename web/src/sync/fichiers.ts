import { request } from "./api";
import type { PieceRecue } from "./lecture";

/** Familles de pièces, dans l’ordre du filtre par type. */
export const FAMILLES = [
  "image",
  "pdf",
  "document",
  "tableur",
  "presentation",
  "archive",
  "audio",
  "video",
  "autre",
] as const;
export type Famille = (typeof FAMILLES)[number];

export const TRIS = ["date", "nom", "taille"] as const;
export type Tri = (typeof TRIS)[number];

/** Pièce d’une lettre lisible du compte, avec sa lettre source. */
export interface PieceGalerie {
  message: string;
  fil: string;
  partie: string;
  nom: string | null;
  mime: string;
  type: Famille;
  taille: number;
  date: number;
  expediteur: { nom: string | null; adresse: string | null };
}

export interface ExpediteurGalerie {
  adresse: string;
  nom: string | null;
  pieces: number;
}

export interface PageGalerie {
  type: Famille | null;
  expediteur: string | null;
  tri: Tri;
  pieces: PieceGalerie[];
  /** Expéditeurs des pièces de la famille choisie, pour le filtre. */
  expediteurs: ExpediteurGalerie[];
  curseur_suivant: string | null;
}

/** Galerie demandée : chaque filtre absent laisse passer toutes les pièces. */
export interface DemandeGalerie {
  type?: Famille;
  expediteur?: string;
  tri: Tri;
}

/** Lit la demande dans l’adresse de la page ; une valeur inconnue est ignorée. */
export function lireDemande(recherche: string): DemandeGalerie {
  const p = new URLSearchParams(recherche);
  const type = FAMILLES.find((f) => f === p.get("type"));
  const tri = TRIS.find((t) => t === p.get("tri")) || "date";
  const expediteur = p.get("expediteur")?.trim().toLowerCase() || undefined;
  return { ...(type && { type }), ...(expediteur && { expediteur }), tri };
}

/** Paramètres d’une demande, dans l’adresse de la page comme dans celle de l’API. */
export function ecrireDemande(
  demande: DemandeGalerie,
  curseur?: string | null,
) {
  const p = new URLSearchParams();
  if (demande.type) p.set("type", demande.type);
  if (demande.expediteur) p.set("expediteur", demande.expediteur);
  if (demande.tri !== "date") p.set("tri", demande.tri);
  if (curseur) p.set("curseur", curseur);
  const texte = p.toString();
  return texte ? `?${texte}` : "";
}

/** Une page de la galerie, rejetée si elle répond à une autre demande. */
export async function lireGalerie(
  demande: DemandeGalerie,
  curseur?: string | null,
  signal?: AbortSignal,
): Promise<PageGalerie> {
  const reponse = await request(
    `/files/attachments${ecrireDemande(demande, curseur)}`,
    "GET",
    undefined,
    signal,
  );
  const page = (await reponse.json()) as PageGalerie | null;
  if (
    page?.tri !== demande.tri ||
    (page.type || undefined) !== demande.type ||
    (page.expediteur || undefined) !== demande.expediteur ||
    !Array.isArray(page.pieces) ||
    !Array.isArray(page.expediteurs)
  )
    throw new Error("Réponse de galerie inattendue.");
  return page;
}

/**
 * Partie de la pièce telle que la lecture la sert. Le serveur ouvre au besoin la lettre
 * source : une pièce ne se lit qu’après elle.
 */
export async function servirPiece(
  piece: PieceGalerie,
  signal?: AbortSignal,
): Promise<Required<Pick<PieceRecue, "partie" | "servi">>> {
  const reponse = await request(
    `/messages/${encodeURIComponent(piece.message)}`,
    "GET",
    undefined,
    signal,
  );
  const corps = (await reponse.json()) as {
    contenu?: { pieces?: PieceRecue[] };
  } | null;
  const servie = corps?.contenu?.pieces?.find((p) => p.partie === piece.partie);
  if (!servie?.partie || !servie.servi)
    throw new Error("Pièce absente de sa lettre.");
  return { partie: servie.partie, servi: servie.servi };
}
