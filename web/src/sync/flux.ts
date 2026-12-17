import { request } from "./api";

/** Visite du Flux : la précédente, en secondes, et la présentation déjà vue ou non. */
export interface Visite {
  precedente: number | null;
  presentee: boolean;
}

/** État du Flux d’une boîte, comme The Feed de HEY. */
export const etatFlux = {
  /** Retient la visite et rend la précédente. */
  async visiter(): Promise<Visite> {
    return (await request("/feed/visit", "POST")).json();
  },
  async presenter(): Promise<void> {
    await request("/feed/presentation", "POST");
  },
};
export type AccesFlux = typeof etatFlux;
