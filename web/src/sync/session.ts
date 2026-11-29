import { request } from "./api";

export interface Session {
  account_id: number;
  address: string;
  expires_at: number;
  contexte?: string;
}

function decode(body: unknown): Session {
  if (
    typeof body !== "object" ||
    body === null ||
    !("account_id" in body) ||
    typeof body.account_id !== "number" ||
    !("address" in body) ||
    typeof body.address !== "string" ||
    !("expires_at" in body) ||
    typeof body.expires_at !== "number"
  )
    throw new Error("Session illisible.");
  return {
    account_id: body.account_id,
    address: body.address,
    expires_at: body.expires_at,
  };
}

async function lireReponse(response: Response): Promise<Session> {
  const session = decode(await response.json());
  const contexte = response.headers.get("x-pli-cache");
  return contexte ? { ...session, contexte } : session;
}

export async function lireSession(): Promise<Session> {
  return lireReponse(await request("/session"));
}

export async function ouvrirSession(
  address: string,
  password: string,
): Promise<Session> {
  const response = await request("/session", "POST", { address, password });
  return lireReponse(response);
}

export async function fermerSession(): Promise<void> {
  await request("/session", "DELETE");
}
