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
  const response = await fetch(`/api/v1${path}`, {
    method,
    headers,
    body,
    credentials: "same-origin",
    redirect: "error",
    ...(signal && { signal }),
  });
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
): Promise<Response> {
  const headers = { Accept: "application/json", ...entetes };
  return echanger(path, "POST", headers, octets, signal);
}

export async function getJson<T>(
  path: `/${string}`,
  decode: (body: unknown) => T,
): Promise<T> {
  const response = await request(path);
  return decode(await response.json());
}

export function sessionDuCompte(compte?: number) {
  const entetes: Record<string, string> = { Accept: "application/json" };
  if (compte) entetes["X-Pli-Compte"] = String(compte);
  return echanger("/session", "GET", entetes, undefined);
}
