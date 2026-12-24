import { compteCourant } from "./onglet";
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export function responseError(status: number, body: unknown): ApiError {
  if (
    typeof body === "object" &&
    body !== null &&
    "code" in body &&
    typeof body.code === "string" &&
    "message" in body &&
    typeof body.message === "string"
  ) {
    return new ApiError(status, body.code, body.message, body);
  }
  return new ApiError(status, "http_error", `Erreur HTTP ${status}.`, body);
}

const sessionEvents = new EventTarget();
let sessionRevision = 0;

export function onSessionExpired(callback: () => void) {
  sessionEvents.addEventListener("expired", callback);
  return () => sessionEvents.removeEventListener("expired", callback);
}

// Chromium abandonne les requêtes en vol quand les interfaces réseau de la machine changent
// (net::ERR_NETWORK_CHANGED) : `fetch` échoue alors sans réponse. Une lecture, ou
// l’ouverture d’une session, repart après une courte pause, deux fois au plus. Une écriture
// ne repart pas : le serveur l’a peut-être déjà faite, et la rejouer la ferait deux fois.
export const PAUSES_RESEAU: readonly number[] = [200, 600];
let pauses = PAUSES_RESEAU;

/** Règle les pauses avant chaque nouvelle tentative ; sans pause, une coupure échoue aussitôt. */
export function reglerReprisesReseau(nouvelles: readonly number[]) {
  pauses = nouvelles;
}

function rejouable(method: string, path: string) {
  return (
    method === "GET" ||
    method === "HEAD" ||
    (method === "POST" && path === "/session")
  );
}

async function chercher(
  url: string,
  init: RequestInit,
  rejouer: boolean,
): Promise<Response> {
  for (let essai = 0; ; essai++) {
    try {
      return await fetch(url, init);
    } catch (erreur) {
      const dernier = essai >= pauses.length;
      if (
        !rejouer ||
        dernier ||
        init.signal?.aborted ||
        !(erreur instanceof TypeError)
      )
        throw erreur;
      await new Promise((suite) => setTimeout(suite, pauses[essai]));
    }
  }
}

async function echanger(
  path: `/${string}`,
  method: string,
  headers: Record<string, string>,
  body: BodyInit | undefined,
  signal?: AbortSignal,
  compte = compteCourant(),
): Promise<Response> {
  const revision = sessionRevision;
  if (
    compte &&
    !path.startsWith("/session") &&
    !path.startsWith("/accounts") &&
    path !== "/health"
  )
    headers["X-Pli-Compte"] = String(compte);
  const response = await chercher(
    `/api/v1${path}`,
    {
      method,
      headers,
      body,
      credentials: "same-origin",
      redirect: "error",
      ...(signal && { signal }),
    },
    rejouable(method, path),
  );
  if (!response.ok) {
    if (
      response.status === 401 &&
      revision === sessionRevision &&
      !(method === "POST" && (path === "/session" || path === "/accounts"))
    ) {
      sessionEvents.dispatchEvent(new Event("expired"));
    }
    throw responseError(
      response.status,
      await response.json().catch(() => null),
    );
  }
  if (path === "/session" && method !== "GET") sessionRevision++;
  return response;
}

export function request(
  path: `/${string}`,
  method = "GET",
  payload?: unknown,
  signal?: AbortSignal,
  compte?: number,
): Promise<Response> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (payload !== undefined) headers["Content-Type"] = "application/json";
  return echanger(
    path,
    method,
    headers,
    JSON.stringify(payload),
    signal,
    compte,
  );
}

/** Envoie des octets tels quels, sous leurs propres en-têtes : un morceau de fichier. */
export function envoyerOctets(
  path: `/${string}`,
  octets: Blob,
  entetes: Record<string, string>,
  signal?: AbortSignal,
  compte?: number,
): Promise<Response> {
  const headers = { Accept: "application/json", ...entetes };
  return echanger(path, "POST", headers, octets, signal, compte);
}

export async function getJson<T>(
  path: `/${string}`,
  decode: (body: unknown) => T,
): Promise<T> {
  const response = await request(path);
  return decode(await response.json());
}

export function sessionDuCompte(compte?: number, activite = false) {
  const entetes: Record<string, string> = { Accept: "application/json" };
  if (compte) entetes["X-Pli-Compte"] = String(compte);
  if (activite) entetes["X-Pli-Activite"] = "1";
  return echanger("/session", "GET", entetes, undefined);
}

/** Restreint les requêtes à la boîte du fil, même lorsque la liste en réunit plusieurs. */
export function requeteDe(compte?: number): typeof request {
  return (chemin, methode, corps, signal) =>
    request(chemin, methode, corps, signal, compte);
}
