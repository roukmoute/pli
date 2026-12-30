import { request, sessionDuCompte } from "./api";
import { lireAccueil, type Sujet } from "./bienvenue";

/** Une boîte dont la messagerie refuse le secret enregistré. */
export interface BoiteAReconnecter {
  id: number;
  adresse: string;
}

export interface LettreAccueil {
  sujet?: Sujet;
  lecture?: number;
  recu: number;
  nouvelle: boolean;
}

export interface Session {
  account_id: number;
  address: string;
  expires_at: number;
  contexte?: string;
  plusieurs_boites?: boolean;
  /** Boîtes de la session à reconnecter, annoncées par la seule lecture de la session. */
  a_reconnecter?: BoiteAReconnecter[];
  /** Absente une fois retirée de la Réception de cette boîte. */
  lettreRecyclage?: LettreAccueil;
  bienvenue?: ReturnType<typeof lireAccueil>;
}

function aReconnecter(body: object): BoiteAReconnecter[] {
  if (!("a_reconnecter" in body) || !Array.isArray(body.a_reconnecter))
    return [];
  return body.a_reconnecter.filter(
    (boite): boite is BoiteAReconnecter =>
      typeof boite?.id === "number" && typeof boite.adresse === "string",
  );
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
  const reconnecter = aReconnecter(body);
  return {
    account_id: body.account_id,
    address: body.address,
    expires_at: body.expires_at,
    // Une confirmation de session se superpose à la copie de l’appareil.
    // Effacer aussi la dernière lettre quand le serveur n’en renvoie plus.
    bienvenue: "bienvenue" in body ? lireAccueil(body.bienvenue) : undefined,
    ...("plusieurs_boites" in body &&
      body.plusieurs_boites === true && { plusieurs_boites: true }),
    ...(reconnecter.length > 0 && { a_reconnecter: reconnecter }),
    ...("recyclage_recu_le" in body &&
      typeof body.recyclage_recu_le === "number" && {
        lettreRecyclage: {
          recu: body.recyclage_recu_le,
          nouvelle:
            "recyclage_a_presenter" in body &&
            body.recyclage_a_presenter === true,
        },
      }),
  };
}

export async function lireReponse(response: Response): Promise<Session> {
  const session = decode(await response.json());
  const contexte = response.headers.get("x-pli-cache");
  return contexte ? { ...session, contexte } : session;
}

export async function lireSession(
  compte?: number,
  activite = false,
): Promise<Session> {
  return lireReponse(await sessionDuCompte(compte, activite));
}

/** Hors appareil de confiance, le navigateur oublie la session à sa fermeture. */
export async function ouvrirSession(
  address: string,
  password: string,
  appareil_de_confiance: boolean,
): Promise<Session> {
  const response = await request("/session", "POST", {
    address,
    password,
    appareil_de_confiance,
  });
  return lireReponse(response);
}

export async function fermerSession(): Promise<void> {
  await request("/session", "DELETE");
}

export interface ComptesLies {
  /** `a_reconnecter` : la messagerie refuse le secret enregistré de la boîte. */
  boites: {
    id: number;
    adresse: string;
    nom?: string;
    libelle?: string;
    couleur?: number;
    a_reconnecter?: boolean;
    absence?: { debut: number | null; fin: number | null };
  }[];
  gestion: boolean;
  administrateur?: boolean;
}
export type BoiteLiee = ComptesLies["boites"][number];
export async function lireComptes(): Promise<ComptesLies> {
  const reponse = await request("/accounts");
  return reponse.json();
}
export async function verifierBoite(
  address: string,
  password: string,
  signal: AbortSignal,
): Promise<{ adresse: string }> {
  const reponse = await request(
    "/accounts/verification",
    "POST",
    { address, password },
    signal,
  );
  return reponse.json();
}
export async function ajouterBoite(address: string, password: string) {
  return lireReponse(await request("/accounts", "POST", { address, password }));
}
export async function choisirBoite(id: number) {
  return lireReponse(await request(`/accounts/${id}/active`, "PUT"));
}
export async function retirerBoite(id: number) {
  const reponse = await request(`/accounts/${id}`, "DELETE");
  return reponse.status === 204 ? undefined : lireReponse(reponse);
}
