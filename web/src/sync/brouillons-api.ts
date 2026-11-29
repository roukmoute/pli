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

export interface Brouillon extends Contenu {
  id: string;
  version: number;
  identite: string;
  modifie: number;
  depot: Depot;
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
