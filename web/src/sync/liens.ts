import { request } from "./api";

/** Un lien de partage tel que son créateur le voit : jamais son jeton. */
export interface Lien {
  id: string;
  /** Création, échéance et révocation, en secondes depuis l’époque Unix. */
  cree_a: number;
  expire_a: number;
  revoque_a: number | null;
}

/** Le lien juste créé : son chemin porte le jeton, que Pli ne redonnera plus. */
export interface LienCree {
  id: string;
  chemin: string;
  cree_a: number;
  expire_a: number;
}

/** Durées qu’un lien peut avoir, en jours. */
export const DUREES = [1, 7, 30, 90] as const;
export type Duree = (typeof DUREES)[number];

function estLienCree(corps: unknown): corps is LienCree {
  if (typeof corps !== "object" || corps === null) return false;
  const l = corps as Record<string, unknown>;
  return (
    typeof l.id === "string" &&
    typeof l.chemin === "string" &&
    l.chemin.startsWith("/p/") &&
    typeof l.cree_a === "number" &&
    typeof l.expire_a === "number"
  );
}

function estLien(valeur: unknown): valeur is Lien {
  if (typeof valeur !== "object" || valeur === null) return false;
  const l = valeur as Record<string, unknown>;
  return (
    typeof l.id === "string" &&
    typeof l.cree_a === "number" &&
    typeof l.expire_a === "number" &&
    (l.revoque_a === null || typeof l.revoque_a === "number")
  );
}

const chemin = (fichier: string) =>
  `/files/${encodeURIComponent(fichier)}/links` as const;

/** Crée un lien de partage du fichier, valable ce nombre de jours. */
export async function creerLien(
  fichier: string,
  jours: Duree,
): Promise<LienCree> {
  const corps: unknown = await (
    await request(chemin(fichier), "POST", { jours })
  ).json();
  if (!estLienCree(corps)) throw new Error("Réponse inattendue du partage.");
  return corps;
}

/** Les liens encore valables du fichier. */
export async function listerLiens(fichier: string): Promise<Lien[]> {
  const corps: unknown = await (await request(chemin(fichier))).json();
  if (!Array.isArray(corps) || !corps.every(estLien))
    throw new Error("Réponse inattendue du partage.");
  return corps;
}

export async function revoquerLien(fichier: string, lien: string) {
  await request(`${chemin(fichier)}/${encodeURIComponent(lien)}`, "DELETE");
}

export const liens = {
  creer: creerLien,
  lister: listerLiens,
  revoquer: revoquerLien,
};
export type AccesLiens = typeof liens;
