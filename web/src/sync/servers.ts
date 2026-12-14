import { ApiError, responseError } from "./api";

export type Protocol = "imap" | "smtp";
export type TlsMode = "implicit" | "starttls";

export interface Endpoint {
  host: string;
  port: number;
  tls: TlsMode;
}

export interface Profile {
  name: string;
  imap: Endpoint;
  smtp: Endpoint;
  domains: string[];
  active: boolean;
  local_test: boolean;
  /** Une boîte encore inconnue s’ouvre à sa première connexion. */
  auto_provisioning: boolean;
  /** Le profil sert aussi les domaines qu’aucun profil actif ne cite. */
  external_mailboxes: boolean;
}

export interface Server extends Profile {
  id: number;
}

export interface Catalog {
  servers: Server[];
  presets: Profile[];
}

export const stages = [
  "resolution",
  "connection",
  "tls",
  "authentication",
] as const;
export type Stage = (typeof stages)[number];
export type Diagnostic = Record<
  Protocol,
  Record<Stage, "ok" | "failed" | "skipped">
>;

export interface Candidate {
  profile: Profile;
  credentials: { username: string; password: string };
}

interface SaveResult {
  diagnostic: Diagnostic;
  server: Server | null;
}

async function request<T>(
  token: string,
  path: string,
  method: string,
  candidate?: unknown,
  base = "/api/admin/v1/servers",
): Promise<T> {
  const headers = new Headers({
    Accept: "application/json",
    Authorization: `Bearer ${token}`,
  });
  if (candidate) headers.set("Content-Type", "application/json");
  const response = await fetch(`${base}${path}`, {
    method,
    headers,
    credentials: "omit",
    redirect: "error",
    body: JSON.stringify(candidate),
  });
  // Une action acceptée ne rend pas de corps.
  if (response.status === 202) return undefined as T;
  const body = await response.json().catch(() => null);
  // A failed save still carries the two protocol reports for the form.
  if (
    !response.ok &&
    !(response.status === 422 && body?.diagnostic && body.server === null)
  ) {
    throw responseError(response.status, body);
  }
  if (body === null) throw new Error("Réponse d’administration illisible.");
  return body;
}

export function listServers(token: string) {
  return request<Catalog>(token, "", "GET");
}

export function testServer(token: string, candidate: Candidate) {
  return request<Diagnostic>(token, "/test", "POST", candidate);
}

export function saveServer(
  token: string,
  id: number | undefined,
  candidate: Candidate,
) {
  return id === undefined
    ? request<SaveResult>(token, "", "POST", candidate)
    : request<SaveResult>(token, `/${id}`, "PUT", candidate);
}

/** Compte vu par l’administration : son identifiant et une adresse masquée. */
export interface AccountRef {
  id: number;
  adresse: string;
}

/** Comptes qu’une désactivation du profil couperait. */
export async function listAffectedAccounts(token: string, id: number) {
  return (
    await request<{ comptes: AccountRef[] }>(token, `/${id}/accounts`, "GET")
  ).comptes;
}

export type Deactivation =
  | { kind: "done"; server: Server }
  | { kind: "confirm"; accounts: AccountRef[] };

/**
 * Désactive le profil si `accounts` nomme exactement ses comptes. Sinon, rend les comptes
 * actuels, à confirmer de nouveau.
 */
export async function deactivateServer(
  token: string,
  id: number,
  accounts: number[],
): Promise<Deactivation> {
  try {
    const server = await request<Server>(token, `/${id}/deactivate`, "POST", {
      comptes: accounts,
    });
    return { kind: "done", server };
  } catch (error) {
    const details =
      error instanceof ApiError && error.status === 409 && error.details;
    if (details && typeof details === "object" && "comptes" in details)
      return { kind: "confirm", accounts: details.comptes as AccountRef[] };
    throw error;
  }
}

export type SyncFailure = "injoignable" | "secret_refuse";

export interface FolderOperations {
  id: number;
  role: string | null;
  /** Heure Unix de la dernière vérification réussie depuis le démarrage. */
  verifie_le: number | null;
}

export type IndexRebuild =
  | { etat: "en_cours"; faites: number; total: number }
  | { etat: "terminee"; lettres: number; fin: number }
  | { etat: "echouee"; fin: number };

export interface AccountOperations extends AccountRef {
  profil: number;
  synchro: {
    derniere_reussite: number | null;
    erreur: { classe: SyncFailure; depuis: number } | null;
    dossiers: FolderOperations[];
  };
  actions_en_attente: number;
  depots_en_attente: number;
  envois_en_file: number;
  indexation: { entetes_a_importer: number; textes_non_indexes: number };
  erreurs_smtp: Record<string, number>;
  espace: { corps: number; fichiers: number };
  index: IndexRebuild | null;
}

export interface Operations {
  comptes: AccountOperations[];
  espace: { base: number; wal: number };
}

const ADMIN = "/api/admin/v1";

export function readOperations(token: string) {
  return request<Operations>(token, "/accounts", "GET", undefined, ADMIN);
}

/** Lance une action d’exploitation : le serveur l’accepte sans rendre de corps. */
function action(token: string, path: string) {
  return request<void>(token, path, "POST", undefined, ADMIN);
}

/** Fait vérifier aussitôt un dossier du compte. */
export function resyncFolder(token: string, account: number, folder: number) {
  return action(token, `/accounts/${account}/folders/${folder}/resync`);
}

export function rebuildSearchIndex(token: string, account: number) {
  return action(token, `/accounts/${account}/search-index/rebuild`);
}

export async function readLogs(token: string) {
  return (
    await request<{ lignes: string[] }>(token, "/logs", "GET", undefined, ADMIN)
  ).lignes;
}

/** Un réglage de l’instance, et si chaque compte peut le surcharger. */
export interface ReglageInstance<T> {
  valeur: T;
  modifiable: boolean;
}

/** Réglages que l’administration pose pour toute l’instance. */
export interface ReglagesInstance {
  theme: ReglageInstance<"clair" | "sombre" | "systeme">;
  langue: ReglageInstance<"fr" | "en">;
  format_horaire: ReglageInstance<"24h" | "12h">;
  largeur_lecture: ReglageInstance<"normale" | "large">;
  densite: ReglageInstance<"confortable" | "compacte">;
  /** Sans valeur, chaque liste garde la taille de page du serveur. */
  lignes_par_page: ReglageInstance<number | null>;
}

const REGLAGES = "/api/admin/v1/preferences";

export function readInstanceSettings(token: string) {
  return request<ReglagesInstance>(token, "", "GET", undefined, REGLAGES);
}

export function saveInstanceSettings(
  token: string,
  reglages: ReglagesInstance,
) {
  return request<ReglagesInstance>(token, "", "PUT", reglages, REGLAGES);
}

const INTEGRATIONS = "/api/admin/v1/integrations";

/** Les intégrations que l’administration permet. */
export interface Integrations {
  kdrive: boolean;
}

export function readIntegrations(token: string) {
  return request<Integrations>(token, "", "GET", undefined, INTEGRATIONS);
}

export function saveIntegrations(token: string, integrations: Integrations) {
  return request<Integrations>(token, "", "PUT", integrations, INTEGRATIONS);
}

const FEDERATION = "/api/admin/v1/federation";

/** Le fournisseur OpenID Connect, tel que l’administration le voit : jamais son secret. */
export interface FournisseurIdentite {
  emetteur: string;
  client: string;
  libelle: string;
  /** Adresse de retour déclarée chez le fournisseur. */
  retour: string;
  /** Une identité inconnue se rattache à la première boîte qu’elle prouve ; sinon refus. */
  creation: boolean;
}

export interface VueFederation {
  fournisseur: FournisseurIdentite | null;
}

export function readFederation(token: string) {
  return request<VueFederation>(token, "", "GET", undefined, FEDERATION);
}

/** Sans `secret`, le secret enregistré reste, pour le même émetteur et le même client. */
export function saveFederation(
  token: string,
  reglage: FournisseurIdentite & { secret?: string },
) {
  return request<VueFederation>(token, "", "PUT", reglage, FEDERATION);
}

export async function removeFederation(token: string) {
  const response = await fetch(FEDERATION, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` },
    credentials: "omit",
    redirect: "error",
  });
  if (!response.ok)
    throw responseError(
      response.status,
      await response.json().catch(() => null),
    );
}
