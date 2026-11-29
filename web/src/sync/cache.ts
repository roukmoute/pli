import { createSignal } from "solid-js";
import type { Session } from "./session";

const NOM = "pli-courrier";
export const APPAREIL = "pli.appareil";
const TABLE = "lectures";
const VERSION = 1;
const LIMITES = {
  vue: 12,
  repere: 12,
  fil: 32,
  corps: 32,
  revision: 1,
} as const;
type Groupe = keyof typeof LIMITES;
export interface Copie<T> {
  valeur: T;
  date: number;
}
interface Ligne extends Copie<unknown> {
  cle: string;
  groupe: Groupe;
  espace: string;
}
let instance: Promise<IDBDatabase> | undefined;
let actif: { espace: string; cache: Promise<CacheDisque> } | undefined;

function base() {
  if (!instance)
    instance = new Promise<IDBDatabase>((resolve, reject) => {
      const demande = indexedDB.open(NOM, VERSION);
      demande.onupgradeneeded = () => {
        demande.result.createObjectStore(TABLE, { keyPath: ["espace", "cle"] });
      };
      demande.onsuccess = () => {
        const db = demande.result;
        db.onversionchange = () => {
          db.close();
          instance = undefined;
        };
        resolve(db);
      };
      demande.onerror = () => reject(demande.error);
    }).catch((erreur) => {
      instance = undefined;
      throw erreur;
    });
  return instance;
}

function transaction(db: IDBDatabase, action: (table: IDBObjectStore) => void) {
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(TABLE, "readwrite");
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    action(tx.objectStore(TABLE));
  });
}
function lignes(db: IDBDatabase, espace: string) {
  return new Promise<Ligne[]>((resolve, reject) => {
    const q = db.transaction(TABLE).objectStore(TABLE).getAll(plage(espace));
    q.onsuccess = () => resolve(q.result);
    q.onerror = () => reject(q.error);
  });
}

type Appareil = Session & { contexte: string; appareil: string };
function plage(espace: string) {
  return IDBKeyRange.bound([espace], [espace, "\uffff"]);
}
function connue(): Appareil | undefined {
  try {
    const texte = localStorage.getItem(APPAREIL);
    if (!texte) return;
    const valeur = JSON.parse(texte);
    if (
      valeur &&
      typeof valeur.appareil === "string" &&
      typeof valeur.contexte === "string"
    )
      return valeur;
  } catch {
    return undefined;
  }
}

// Le contexte vient de la session HTTP. Le dernier nombre désigne son expiration.
function espaceDe(s?: Appareil) {
  return s?.contexte.split(".").slice(0, 3).concat(s.appareil).join(".");
}
function proprietaire(s: { contexte: string }) {
  return s.contexte.split(".").slice(0, 2).join(".");
}
function autorisee(s: Session): s is Session & { contexte: string } {
  if (!s.contexte || !/^\d+\.\d+\.\d+\.\d+$/.test(s.contexte)) return false;
  const n = s.contexte.split(".").map(Number);
  return (
    n.every(Number.isSafeInteger) &&
    n[1] === s.account_id &&
    n[3] === s.expires_at &&
    n[3] * 1000 > Date.now()
  );
}
async function ouvrir(espace: string) {
  const db = await base();
  const cartes = new Map<string, Ligne>();
  for (const ligne of (await lignes(db, espace)).sort(
    (a, b) => a.date - b.date,
  ))
    if (ligne.espace === espace) cartes.set(ligne.cle, ligne);
  const [sature, signaler] = createSignal(false);
  const valide = () => {
    const s = connue();
    return s && autorisee(s) && espaceDe(s) === espace;
  };
  function prendre<T>(groupe: Groupe, id: string): Copie<T> | undefined {
    if (!valide()) return;
    return cartes.get(`${groupe}/${id}`) as Copie<T> | undefined;
  }
  function ecrire<T>(groupe: Groupe, id: string, valeur: T) {
    if (!valide()) return;
    const cle = `${groupe}/${id}`;
    const ligne: Ligne = { cle, groupe, espace, valeur, date: Date.now() };
    cartes.delete(cle);
    cartes.set(cle, ligne);
    const famille = [...cartes.values()].filter((c) => c.groupe === groupe);
    const ancienne =
      famille.length > LIMITES[groupe] ? famille[0].cle : undefined;
    if (ancienne) cartes.delete(ancienne);
    void transaction(db, (table) => {
      if (ancienne) table.delete([espace, ancienne]);
      table.put(ligne);
    }).catch(() => signaler(true));
  }
  return { espace, prendre, ecrire, sature };
}
export type CacheDisque = Awaited<ReturnType<typeof ouvrir>>;

async function retirerEspace(ancien?: Appareil) {
  const espace = espaceDe(ancien);
  if (espace)
    await transaction(await base(), (table) => table.delete(plage(espace)));
}
export async function effacerAppareil() {
  const precedent = connue();
  actif = undefined;
  try {
    localStorage.removeItem(APPAREIL);
  } catch {
    return;
  }
  await retirerEspace(precedent).catch(() => {});
}

async function charger(s: Appareil, precedent?: Appareil) {
  const espace = espaceDe(s) as string;
  localStorage.setItem(APPAREIL, JSON.stringify(s));
  if (actif?.espace !== espace) {
    actif = {
      espace,
      cache: (async () => {
        if (espaceDe(precedent) !== espace) await retirerEspace(precedent);
        return ouvrir(espace);
      })(),
    };
  }
  const cache = await actif.cache;
  return espaceDe(connue()) === espace ? cache : undefined;
}
export async function choisirAppareil(s: Session, confiance: boolean) {
  if (!confiance || !autorisee(s)) {
    await effacerAppareil();
    return;
  }
  return charger({ ...s, appareil: crypto.randomUUID() }, connue()).catch(
    () => undefined,
  );
}
export async function confirmerAppareil(s: Session) {
  const precedent = connue();
  if (!precedent) return;
  if (!autorisee(s) || proprietaire(s) !== proprietaire(precedent)) {
    await effacerAppareil();
    return;
  }
  return charger({ ...s, appareil: precedent.appareil }, precedent).catch(
    () => undefined,
  );
}
// Le serveur confirme le compte et la révision de tri avec le document HTML.
// Un navigateur sans Server-Timing attend la confirmation par GET /session.
export async function reprendreAppareil() {
  const s = connue();
  if (!s) return;
  const navigation = performance.getEntriesByType?.("navigation")[0] as
    | PerformanceNavigationTiming
    | undefined;
  const contexte = navigation?.serverTiming?.find(
    (m) => m.name === "pli",
  )?.description;
  if (!contexte) return;
  const session = {
    ...s,
    contexte,
    expires_at: Number(contexte.split(".")[3]),
  };
  if (!autorisee(session) || proprietaire(session) !== proprietaire(s)) return;
  const cache = await confirmerAppareil(session);
  if (cache) return { session, cache };
}
