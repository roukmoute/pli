import { request } from "./api";

/** Ce que le serveur annonce du fournisseur d’identité, s’il en a un. */
export interface AnnonceFederation {
  fournisseur?: {
    libelle: string;
    /** Identité reconnue qui attend sa première boîte. */
    attente?: string;
    /** Pour une session de gestion : l’identité ouvre-t-elle ce profil ? */
    rattachee?: boolean;
  };
}

export async function lireFederation(): Promise<AnnonceFederation> {
  return (await request("/federation")).json();
}

/** Le navigateur part chez le fournisseur ; il revient par `/api/v1/federation/retour`. */
export function adresseConnexion(confiance: boolean) {
  return `/api/v1/federation/debut${confiance ? "?confiance=1" : ""}`;
}

export const ADRESSE_RATTACHEMENT = "/api/v1/federation/debut?rattacher=1";

export async function abandonnerRattachement() {
  await request("/federation/attente", "DELETE");
}

export async function detacherIdentite() {
  await request("/federation/identite", "DELETE");
}

/** Prouve de nouveau le secret d’une boîte de la session, sans changer la boîte active. */
export async function reconnecterBoite(id: number, password: string) {
  await request(`/accounts/${id}/secret`, "PUT", { password });
}

/** Issues qu’un retour du fournisseur annonce par le paramètre `federation`. */
export type IssueFederation =
  | "refusee"
  | "inconnue"
  | "annulee"
  | "indisponible"
  | "deja_liee"
  | "a_rattacher"
  | "rattachee";

const ISSUES: readonly IssueFederation[] = [
  "refusee",
  "inconnue",
  "annulee",
  "indisponible",
  "deja_liee",
  "a_rattacher",
  "rattachee",
];

/** Lit l’issue d’un retour du fournisseur et la retire de l’adresse affichée. */
export function prendreIssue(
  lieu: Location = location,
): IssueFederation | undefined {
  const parametres = new URLSearchParams(lieu.search);
  const issue = parametres.get("federation");
  if (issue === null) return undefined;
  parametres.delete("federation");
  const reste = parametres.toString();
  history.replaceState(
    history.state,
    "",
    `${lieu.pathname}${reste ? `?${reste}` : ""}`,
  );
  return ISSUES.find((connue) => connue === issue);
}

// Le choix « Appareil de confiance » traverse l’aller-retour chez le fournisseur.
const CONFIANCE = "pli.federation.confiance";

export function noterConfiance(
  confiance: boolean,
  stockage: Storage = sessionStorage,
) {
  stockage.setItem(CONFIANCE, confiance ? "1" : "0");
}

/** Le choix noté avant le départ chez le fournisseur, lu une seule fois. */
export function reprendreConfiance(
  stockage: Storage = sessionStorage,
): boolean | undefined {
  const valeur = stockage.getItem(CONFIANCE);
  stockage.removeItem(CONFIANCE);
  return valeur === null ? undefined : valeur === "1";
}
