import { ApiError, request } from "./api";

/** Le champ examiné (`from`, `to`, `subject`…), sa comparaison et sa valeur. */
export interface Condition {
  property: string;
  operator: string;
  value: string;
}

/** Ce que fait la règle et sa cible : un dossier, une adresse ou rien. */
export interface Action {
  type: string;
  value?: string | null;
}

/** Une règle de tri, au format de l’API des filtres d’Infomaniak. */
export interface Regle {
  name: string;
  is_enabled: boolean;
  has_all_of: boolean;
  conditions: Condition[];
  actions: Action[];
}

/** Les règles relues chez l’hébergeur, dans leur ordre d’application. */
export interface EtatRegles {
  /** Service Mail confié, nul tant qu’aucun jeton ne l’est. */
  hebergement: number | null;
  regles: Regle[];
  /** Dernière relecture réussie, en secondes depuis l’époque Unix. */
  relu_a: number | null;
}

export interface Refus {
  code: string;
  message: string;
}

/** L’état relu après l’opération, et le refus qui l’a peut-être empêchée. */
export interface Issue {
  etat: EtatRegles;
  refus: Refus | null;
}

function estEtat(corps: unknown): corps is EtatRegles {
  return (
    typeof corps === "object" &&
    corps !== null &&
    "regles" in corps &&
    Array.isArray(corps.regles)
  );
}

/** Un refus de l’hébergeur porte encore l’état relu : il s’affiche avec son explication. */
async function operer(
  path: `/${string}`,
  method: string,
  payload?: unknown,
): Promise<Issue> {
  try {
    const reponse = await request(path, method, payload);
    return { etat: await reponse.json(), refus: null };
  } catch (erreur) {
    if (erreur instanceof ApiError && estEtat(erreur.details)) {
      const { hebergement, regles, relu_a } = erreur.details;
      return {
        etat: { hebergement, regles, relu_a },
        refus: { code: erreur.code, message: erreur.message },
      };
    }
    throw erreur;
  }
}

export const regles = {
  lire: () => operer("/rules", "GET"),
  confier: (jeton: string, hebergement: number) =>
    operer("/rules/access", "PUT", {
      token: jeton,
      mail_hosting_id: hebergement,
    }),
  oublier: () => operer("/rules/access", "DELETE"),
  creer: (regle: Regle) => operer("/rules", "POST", regle),
  modifier: (ancien: string, regle: Regle) =>
    operer("/rules", "PATCH", { ...regle, old_name: ancien }),
  activer: (nom: string, active: boolean) =>
    operer("/rules/activation", "PUT", { name: nom, is_enabled: active }),
  supprimer: (nom: string) =>
    operer(`/rules?name=${encodeURIComponent(nom)}`, "DELETE"),
  reordonner: (ordre: string[]) =>
    operer("/rules/order", "PUT", { order: ordre }),
};

export type AccesRegles = typeof regles;
