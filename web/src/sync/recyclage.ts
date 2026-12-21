import { request } from "./api";

/** Périodes proposées, en jours : 30 jours, 90 jours ou 2 ans. */
export const PERIODES = [30, 90, 730] as const;
export type Periode = (typeof PERIODES)[number];
export type GenreRegle = "adresse" | "domaine";

export interface RegleRecyclage {
  genre: GenreRegle;
  cible: string;
  jours: Periode;
}

export interface EtatRecyclage {
  /** Période du Flux, ou `null` quand il ne se recycle pas. */
  flux: Periode | null;
  regles: RegleRecyclage[];
  /** Correspondants fréquents, sans réglage. */
  suggestions: string[];
  noms?: Record<string, string>;
  presentation_lue: boolean;
}

export type ActionLettre = "non_lue" | "retirer" | "remettre";

export const recyclage = {
  async lire(): Promise<EtatRecyclage> {
    return (await request("/recycling")).json();
  },
  /** Règle une cible ; rend le nombre de fils que le réglage recycle aussitôt. */
  async regler(
    genre: "flux" | GenreRegle,
    cible: string,
    jours: Periode | null,
  ): Promise<number> {
    return (
      await (await request("/recycling", "PUT", { genre, cible, jours })).json()
    ).aussitot;
  },
  async exclu(fil: string): Promise<boolean> {
    return (
      await (
        await request(`/threads/${encodeURIComponent(fil)}/recycling`)
      ).json()
    ).exclu;
  },
  async exclure(fil: string, exclu: boolean): Promise<boolean> {
    return (
      await (
        await request(`/threads/${encodeURIComponent(fil)}/recycling`, "PUT", {
          exclu,
        })
      ).json()
    ).exclu;
  },
  async classerPresentation(action: ActionLettre): Promise<number> {
    return (
      await (await request("/recycling/presentation", "PUT", { action })).json()
    ).recu_le;
  },
  async lirePresentation(): Promise<void> {
    await request("/recycling/presentation", "POST");
  },
};
export type AccesRecyclage = typeof recyclage;
