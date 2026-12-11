import { request } from "./api";

/** Destinataire que le relais SMTP a déjà accepté pour un envoi du compte. */
export interface Suggestion {
  adresse: string;
  nom: string | null;
  envois: number;
}

/** Longueur d’une saisie que le serveur accepte, en caractères. */
const LONGUEUR_MAX = 128;

/**
 * Saisie à chercher parmi les destinataires du compte, sans ses blancs de bord. Il lui
 * faut une lettre ou un chiffre, et pas plus de caractères que le serveur n’en accepte.
 */
export function cherchable(saisie: string): string | undefined {
  const requete = saisie.trim();
  if (/[\p{L}\p{N}]/u.test(requete) && [...requete].length <= LONGUEUR_MAX)
    return requete;
  return undefined;
}

function estSuggestion(valeur: unknown): valeur is Suggestion {
  const s = valeur as Suggestion | null;
  return (
    typeof s?.adresse === "string" &&
    (s.nom === null || typeof s.nom === "string") &&
    typeof s.envois === "number"
  );
}

/** Destinataires du compte actif dont le nom ou l’adresse a un mot qui commence ainsi. */
export async function suggerer(
  requete: string,
  signal: AbortSignal,
): Promise<Suggestion[]> {
  const reponse = await request(
    `/recipients/suggest?q=${encodeURIComponent(requete)}`,
    "GET",
    undefined,
    signal,
  );
  const corps = (await reponse.json()) as {
    requete?: unknown;
    suggestions?: unknown;
  } | null;
  if (corps?.requete !== requete || !Array.isArray(corps.suggestions))
    throw new Error("Réponse de suggestion inattendue.");
  return corps.suggestions.filter(estSuggestion);
}

/**
 * Rang surligné après une flèche : la liste boucle, et sans rang surligné la flèche
 * vers le bas part du premier, celle vers le haut du dernier.
 */
export function deplacer(
  rang: number | undefined,
  total: number,
  sens: 1 | -1,
): number {
  if (rang === undefined) return sens === 1 ? 0 : total - 1;
  return (rang + sens + total) % total;
}
