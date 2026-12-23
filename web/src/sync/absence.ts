import { ApiError, request } from "./api";

/** Le répondeur de la boîte, conservé dans Pli même à l’arrêt. */
export interface ReponseAbsence {
  active: boolean;
  nouveaux: boolean;
  message: string;
  /** Début et fin, en secondes Unix ; nuls sans borne. */
  debut: number | null;
  fin: number | null;
}

/** La redirection active : ses adresses et le sort de la copie gardée dans la boîte. */
export interface Destinations {
  adresses: string[];
  garder_copie: boolean;
}

/**
 * L’état d’une fonction relue chez l’hébergeur : un jeton confié ou non, une relecture
 * réussie ou non, et le réglage actif, nul quand il n’y en a pas.
 */
interface Etat {
  acces: boolean;
  relu: boolean;
}

export interface EtatAbsence extends Etat {
  reponse: ReponseAbsence | null;
}

export interface EtatRedirection extends Etat {
  redirection: Destinations | null;
}

export interface Refus {
  code: string;
  message: string;
}

/** L’état relu après l’opération, et le refus qui l’a peut-être empêchée. */
export interface Issue<E> {
  etat: E;
  refus: Refus | null;
}

/** Un refus porte encore l’état relu, sous la clé de sa fonction. */
function etatDuRefus(corps: unknown, cle: string): Etat | undefined {
  if (
    typeof corps === "object" &&
    corps !== null &&
    "acces" in corps &&
    typeof corps.acces === "boolean" &&
    "relu" in corps &&
    typeof corps.relu === "boolean" &&
    cle in corps
  ) {
    const { acces, relu } = corps;
    return { acces, relu, [cle]: (corps as Record<string, unknown>)[cle] };
  }
}

async function operer<E extends Etat>(
  path: `/${string}`,
  method: string,
  cle: string,
  payload?: unknown,
  compte?: number,
): Promise<Issue<E>> {
  try {
    const reponse = await request(path, method, payload, undefined, compte);
    return { etat: await reponse.json(), refus: null };
  } catch (erreur) {
    const etat =
      erreur instanceof ApiError ? etatDuRefus(erreur.details, cle) : undefined;
    if (etat && erreur instanceof ApiError) {
      return {
        etat: etat as E,
        refus: { code: erreur.code, message: erreur.message },
      };
    }
    throw erreur;
  }
}

export const absence = {
  lire: (compte: number) =>
    operer<EtatAbsence>("/auto-reply", "GET", "reponse", undefined, compte),
  repondre: (reglage: ReponseAbsence, compte: number) =>
    operer<EtatAbsence>("/auto-reply", "PUT", "reponse", reglage, compte),
  arreter: (compte: number) =>
    operer<EtatAbsence>("/auto-reply", "DELETE", "reponse", undefined, compte),
};
export type AccesAbsence = typeof absence;

export const redirection = {
  lire: () => operer<EtatRedirection>("/forwarding", "GET", "redirection"),
  /** Transfère le courrier reçu à ces adresses, en gardant ou non une copie. */
  rediriger: (adresses: string[], garderCopie: boolean) =>
    operer<EtatRedirection>("/forwarding", "PUT", "redirection", {
      adresses,
      garder_copie: garderCopie,
    }),
  arreter: () =>
    operer<EtatRedirection>("/forwarding", "DELETE", "redirection"),
};
export type AccesRedirection = typeof redirection;
