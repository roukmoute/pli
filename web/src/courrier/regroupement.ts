import type { Fil } from "../sync";
import type { LettreAccueil } from "../sync/session";

export type LigneClassable = Pick<
  Fil,
  "id" | "date" | "non_lu" | "ouverture" | "groupe"
> & { compte?: number; expediteur?: Fil["expediteur"] };
export interface Paquet<T> {
  cle: string;
  fils: T[];
}

// Conserver la position du fil le plus haut dans chaque section, même si
// une page suivante vient compléter le groupe.
export function regrouper<T extends LigneClassable>(
  lignes: (T | LettreAccueil)[],
) {
  const groupes = new Map<string, Paquet<T>>();
  const resultat: (T | LettreAccueil | Paquet<T>)[] = [];
  for (const f of lignes) {
    if (!("id" in f) || !f.groupe) {
      resultat.push(f);
      continue;
    }
    const cle = JSON.stringify([f.compte, f.groupe]);
    const groupe = groupes.get(cle);
    if (groupe) groupe.fils.push(f);
    else {
      const paquet = { cle, fils: [f] };
      groupes.set(cle, paquet);
      resultat.push(paquet);
    }
  }
  return resultat.map((f) =>
    "fils" in f && f.fils.length === 1 ? f.fils[0] : f,
  );
}
