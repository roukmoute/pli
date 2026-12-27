import { request } from "../../sync/api";
import type { Periode } from "../../sync/recyclage";
import type { DecisionTri, DestinationTri } from "../../sync/tri-api";

export interface Profil {
  nom: string;
  principal: string;
  autre: string;
  photo: string;
  note: string;
  etiquette: string;
  notifier: boolean;
  grouper: boolean;
  masquer: boolean;
}
export interface Fiche {
  compte: number;
  adresse: string;
  origine: string;
  nom: string | null;
  version: number;
  profil: Profil;
  decision: DecisionTri | null;
  jours: Periode | null;
  etiquettes: string[];
}
export type Destination = DestinationTri | "refus";
export type Filtre = "tous" | "de" | "a" | "etiquette";
export interface Echange {
  id: string;
  objet: string;
  date: number;
  nom: string | null;
  adresse: string | null;
  extrait: string;
  nombre: number;
  non_lu: boolean;
}
interface Page {
  compte: number;
  fils: Echange[];
  suite: boolean;
}

export function personnes(compte: number, adresse: string) {
  const cible = new URLSearchParams({ adresse });
  async function lire<T extends { compte: number }>(
    chemin: `/people/${string}`,
    data?: unknown,
    signal?: AbortSignal,
  ): Promise<T> {
    const r = await request(chemin, data ? "PUT" : "GET", data, signal, compte);
    const resultat: T = await r.json();
    if (resultat.compte !== compte) throw Error("Boîte inattendue.");
    return resultat;
  }
  return {
    ouvrir: (signal: AbortSignal) =>
      lire<Fiche>(`/people/profile?${cible}`, undefined, signal),
    enregistrer: (fiche: Fiche, delta: Partial<Profil>) =>
      lire<Fiche>("/people/profile", {
        adresse,
        version: fiche.version,
        profil: { ...fiche.profil, ...delta },
      }),
    trier: (decision: Fiche["decision"], destination: Destination) =>
      lire<Fiche>("/people/delivery", {
        adresse,
        revision: decision?.revision ?? 0,
        destination,
      }),
    echanges: (
      filtre: Filtre,
      etiquette: string,
      signal: AbortSignal,
      apres?: Echange,
    ) => {
      const params = new URLSearchParams(cible);
      if (filtre === "etiquette") params.set("etiquette", etiquette);
      else params.set("sens", filtre);
      if (apres) {
        params.set("avant", String(apres.date));
        params.set("fil", apres.id);
      }
      return lire<Page>(`/people/threads?${params}`, undefined, signal);
    },
  };
}
export type ApiFiche = ReturnType<typeof personnes>;

export async function vignette(fichier: File) {
  if (
    !["image/jpeg", "image/png"].includes(fichier.type) ||
    fichier.size > 5 * 1024 * 1024
  )
    throw Error();
  const image = await createImageBitmap(fichier);
  try {
    const toile = document.createElement("canvas");
    toile.width = toile.height = 144;
    const c = toile.getContext("2d");
    if (!c) throw Error();
    const cote = Math.min(image.width, image.height);
    c.fillStyle = "white";
    c.fillRect(0, 0, 144, 144);
    c.drawImage(
      image,
      (image.width - cote) / 2,
      (image.height - cote) / 2,
      cote,
      cote,
      0,
      0,
      144,
      144,
    );
    return toile.toDataURL("image/jpeg", 0.8);
  } finally {
    image.close();
  }
}
