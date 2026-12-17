import { request } from "./api";

/** Lettre envoyée dont le fil remonte, ou remontera, sans réponse. */
export interface Remontee {
  /** Message-ID de la lettre, qui désigne la remontée. */
  id: string;
  objet: string;
  destinataires: string[];
  envoye_le: number;
  remonte_le: number;
  /** Fil de la lettre, une fois sa copie classée dans Envoyés. */
  fil?: string;
}

export interface Remontees {
  a_venir: Remontee[];
  remontees: Remontee[];
}

/** Remontées de la boîte, comme le « Bubble Up » de HEY : à venir, et faites. */
export const remontees = {
  async lire(): Promise<Remontees> {
    return (await request("/bubble-ups")).json();
  },
  async retirer(id: string): Promise<void> {
    await request(`/bubble-ups/${encodeURIComponent(id)}`, "DELETE");
  },
};
export type AccesRemontees = typeof remontees;
