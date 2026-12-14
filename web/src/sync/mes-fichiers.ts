import { ApiError, envoyerOctets, request } from "./api";
import type { PieceJointe } from "./brouillons-api";

/** Une entrée d’un dossier de « Mes fichiers ». */
export interface EntreeFichier {
  id: string;
  genre: "dossier" | "fichier";
  nom: string;
  /** Avance à chaque renommage ou déplacement. */
  version: number;
  type?: string;
  taille: number;
  modifie: number;
}

/** Un dossier du chemin qui mène au dossier ouvert. */
export interface Repere {
  id: string;
  nom: string;
}

/** Espace du compte, en octets : ses fichiers et les pièces de ses brouillons. */
export interface Espace {
  utilise: number;
  quota: number;
}

export interface ContenuDossier {
  dossier: string | null;
  chemin: Repere[];
  entrees: EntreeFichier[];
  espace: Espace;
}

const dans = (dossier?: string | null) =>
  dossier ? `?dossier=${encodeURIComponent(dossier)}` : "";

function estContenu(corps: unknown): corps is ContenuDossier {
  const c = corps as ContenuDossier | null;
  return (
    Array.isArray(c?.chemin) &&
    Array.isArray(c?.entrees) &&
    typeof c?.espace?.utilise === "number" &&
    typeof c?.espace?.quota === "number"
  );
}

/** Le dossier ouvert, ou la racine sans dossier. */
export async function lireDossier(
  dossier?: string | null,
  signal?: AbortSignal,
): Promise<ContenuDossier> {
  const reponse = await request(
    `/files${dans(dossier)}`,
    "GET",
    undefined,
    signal,
  );
  const corps: unknown = await reponse.json();
  if (!estContenu(corps))
    throw new Error("Réponse de « Mes fichiers » inattendue.");
  return corps;
}

/** Importe le fichier en flux. Un nom déjà pris dans le dossier devient « nom (2) ». */
export async function importerFichier(
  fichier: Blob,
  nom: string,
  dossier?: string | null,
): Promise<EntreeFichier> {
  const reponse = await envoyerOctets(`/files${dans(dossier)}`, fichier, {
    "X-Pli-Nom": encodeURIComponent(nom),
    "Content-Type": fichier.type || "application/octet-stream",
  });
  return reponse.json();
}

export async function creerDossier(
  nom: string,
  dossier?: string | null,
): Promise<EntreeFichier> {
  const reponse = await request("/files/folders", "POST", {
    nom,
    dossier: dossier ?? null,
  });
  return reponse.json();
}

/** Renomme ou déplace l’entrée, à partir de la version lue. */
export async function modifierEntree(
  entree: EntreeFichier,
  changement: { nom?: string; dossier?: string | null },
): Promise<EntreeFichier> {
  const reponse = await request(
    `/files/${encodeURIComponent(entree.id)}`,
    "PATCH",
    { ...changement, version: entree.version },
  );
  return reponse.json();
}

export async function supprimerEntree(id: string): Promise<void> {
  await request(`/files/${encodeURIComponent(id)}`, "DELETE");
}

/** Octets du fichier, à enregistrer sous son nom. */
export async function lireFichier(
  id: string,
  signal?: AbortSignal,
): Promise<Blob> {
  const reponse = await request(
    `/files/${encodeURIComponent(id)}/content`,
    "GET",
    undefined,
    signal,
  );
  return reponse.blob();
}

/** Joint au brouillon une copie figée du fichier, sous l’identifiant de pièce donné. */
export async function joindreCopie(
  brouillon: string,
  piece: string,
  fichier: string,
): Promise<PieceJointe> {
  const reponse = await request(
    `/drafts/${encodeURIComponent(brouillon)}/attachments/copy`,
    "POST",
    { piece, fichier },
  );
  return reponse.json();
}

/** L’espace nécessaire et l’espace libre d’un refus de quota, ou rien. */
export function manque(
  erreur: unknown,
): { necessaire: number; libre: number } | undefined {
  if (!(erreur instanceof ApiError) || erreur.code !== "quota_depasse") return;
  const details = erreur.details as { necessaire?: unknown; libre?: unknown };
  const { necessaire, libre } = details ?? {};
  return typeof necessaire === "number" && typeof libre === "number"
    ? { necessaire, libre }
    : undefined;
}
