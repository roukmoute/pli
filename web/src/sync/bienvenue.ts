import { request } from "./api";

const sujets = [
  "bienvenue",
  "boites",
  "navigation",
  "tri",
  "suivi",
  "correspondants",
] as const;
export type Sujet = (typeof sujets)[number];
export type Conseil = {
  sujet: Sujet;
  recu: number;
  nouvelle: boolean;
  lecture?: number;
};

export function lireAccueil(liste: unknown): "visite" | Conseil[] {
  const lettres: Conseil[] = [];
  if (!Array.isArray(liste)) return lettres;
  for (const l of liste) {
    if (!sujets.includes(l?.sujet)) continue;
    if (l.sujet === "bienvenue" && l.recu === null) return "visite";
    if (typeof l.recu !== "number") continue;
    lettres.push({
      sujet: l.sujet,
      recu: l.recu,
      nouvelle: l.lecture === null,
      lecture: typeof l.lecture === "number" ? l.lecture : undefined,
    });
  }
  return lettres;
}

export type GesteAccueil =
  | { action: "passer" | "accepter" }
  | { action: "lire" | "retirer" | "non_lue"; sujet: Sujet };

export async function agirAccueil(geste: GesteAccueil) {
  const reponse = await request("/welcome", "POST", geste);
  const etat = lireAccueil(await reponse.json());
  if (etat === "visite") throw new Error("Visite en attente.");
  return etat;
}
