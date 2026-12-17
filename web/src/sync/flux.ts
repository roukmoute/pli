import { request } from "./api";

/** Visite du Flux : la précédente, en secondes, et la présentation déjà vue ou non. */
export interface Visite {
  precedente: number | null;
  presentee: boolean;
}

/** État du Flux d’une boîte, comme The Feed de HEY : par défaut, celle de l’onglet. */
export function accesFlux(requete: typeof request = request) {
  return {
    /** Retient la visite et rend la précédente. */
    async visiter(): Promise<Visite> {
      return (await requete("/feed/visit", "POST")).json();
    },
    async presenter(): Promise<void> {
      await requete("/feed/presentation", "POST");
    },
  };
}
export const etatFlux = accesFlux();
export type AccesFlux = ReturnType<typeof accesFlux>;
