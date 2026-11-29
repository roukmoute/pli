import type { Contact } from "./adresses";
import { request } from "./api";

export interface Destinataires {
  to: Contact[];
  cc: Contact[];
  bcc: Contact[];
}
export type ChampAdresses = keyof Destinataires;

/** Ce que l’on écrit dans un brouillon. */
export interface Contenu {
  destinataires: Destinataires;
  objet: string;
  texte: string;
  html: string;
}

/** Issue de la copie du brouillon dans le dossier Brouillons de la messagerie. */
export type Depot = "en_attente" | "depose" | "refuse" | "sans_dossier";

/** Geste qui prépare un brouillon à partir d’une lettre : il termine la route de l’API. */
export type GenreReponse = "reply" | "reply-all" | "forward";

/** Lettre d’origine d’une réponse ou d’un transfert. */
export interface Origine {
  message: string;
  fil: string | null;
  genre: GenreReponse;
}

/** Pièce de la lettre transférée, reprise par référence. */
export interface PieceReprise {
  partie: number;
  nom: string | null;
  mime: string;
  taille: number;
}

export interface Brouillon extends Contenu {
  id: string;
  version: number;
  identite: string;
  modifie: number;
  depot: Depot;
  en_reponse_a: string | null;
  references: string[];
  origine: Origine | null;
  pieces_reprises: PieceReprise[];
}

export interface ResumeBrouillon {
  id: string;
  version: number;
  destinataires: Destinataires;
  objet: string;
  extrait: string;
  modifie: number;
  depot: Depot;
}

export async function listerBrouillons(): Promise<ResumeBrouillon[]> {
  const reponse = await request("/drafts");
  return (await reponse.json()).brouillons;
}

export async function lireBrouillon(id: string): Promise<Brouillon> {
  const reponse = await request(`/drafts/${id}`);
  return reponse.json();
}

/** Remplace la version lue. Le serveur refuse si une autre a été enregistrée depuis. */
export async function enregistrerBrouillon(
  id: string,
  version: number,
  contenu: Contenu,
): Promise<Brouillon> {
  const reponse = await request(`/drafts/${id}`, "PUT", {
    version_attendue: version,
    ...contenu,
  });
  return reponse.json();
}

export async function abandonnerBrouillon(id: string): Promise<void> {
  await request(`/drafts/${id}`, "DELETE");
}

/**
 * Crée, sous l’identifiant donné, le brouillon d’une réponse à la lettre ou de son
 * transfert. Renvoyer la même demande rend le brouillon déjà créé.
 */
export async function preparerReponse(
  message: string,
  genre: GenreReponse,
  id: string,
): Promise<Brouillon> {
  const reponse = await request(
    `/messages/${encodeURIComponent(message)}/${genre}`,
    "POST",
    { id },
  );
  return reponse.json();
}
