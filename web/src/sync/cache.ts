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
  operation: Number.POSITIVE_INFINITY,
  brouillon: Number.POSITIVE_INFINITY,
  redaction: 24,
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
function lignes(db: IDBDatabase, cles: IDBKeyRange) {
  return new Promise<Ligne[]>((resolve, reject) => {
    const q = db.transaction(TABLE).objectStore(TABLE).getAll(cles);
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
function espaceOperations(espace: string) {
  const [utilisateur, compte, , appareil] = espace.split(".");
  return `operations.${utilisateur}.${compte}.${appareil}`;
}
// Un autre onglet peut avoir fermé sa rédaction depuis l’ouverture de ce cache.
// Seules les copies en attente du compte et de cet appareil sont relues.
async function releverBrouillons(
  db: IDBDatabase,
  commandes: string,
  cartes: Map<string, Ligne>,
  autorise: () => boolean,
) {
  if (!autorise()) return;
  const avant = new Map(
    [...cartes].filter(([, l]) => l.groupe === "brouillon"),
  );
  const plage = IDBKeyRange.bound(
    [commandes, "brouillon/"],
    [commandes, "brouillon/\uffff"],
  );
  const lues = await lignes(db, plage);
  if (!autorise()) return;
  const distantes = new Map(lues.map((l) => [l.cle, l]));
  for (const cle of new Set([...avant.keys(), ...distantes.keys()])) {
    if (avant.get(cle) !== cartes.get(cle)) continue;
    const ligne = distantes.get(cle);
    if (ligne) cartes.set(cle, ligne);
    else cartes.delete(cle);
  }
}
async function ouvrir(espace: string) {
  const commandes = espaceOperations(espace);
  const db = await base();
  const cartes = new Map<string, Ligne>();
  const lots = await Promise.all([
    lignes(db, plage(espace)),
    lignes(db, plage(commandes)),
  ]);
  for (const ligne of lots.flat().sort((a, b) => a.date - b.date))
    cartes.set(ligne.cle, ligne);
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
    const portee =
      groupe === "operation" || groupe === "brouillon" ? commandes : espace;
    const ligne: Ligne = {
      cle,
      groupe,
      espace: portee,
      valeur,
      date: Date.now(),
    };
    cartes.delete(cle);
    cartes.set(cle, ligne);
    const famille = [...cartes.values()].filter((c) => c.groupe === groupe);
    const ancienne =
      famille.length > LIMITES[groupe] ? famille[0].cle : undefined;
    if (ancienne) cartes.delete(ancienne);
    return transaction(db, (table) => {
      if (ancienne) table.delete([portee, ancienne]);
      table.put(ligne);
    }).then(
      () => true,
      () => {
        signaler(true);
        return false;
      },
    );
  }
  function toutes<T>(groupe: Groupe): [string, T][] {
    if (!valide()) return [];
    return [...cartes.values()]
      .filter((l) => l.groupe === groupe)
      .map((l) => [l.cle.slice(groupe.length + 1), l.valeur as T]);
  }
  function retirer(groupe: Groupe, id: string) {
    if (!valide()) return;
    const cle = `${groupe}/${id}`;
    const ligne = cartes.get(cle);
    if (!ligne) return;
    cartes.delete(cle);
    void transaction(db, (t) => t.delete([ligne.espace, cle])).catch(() =>
      signaler(true),
    );
  }
  async function relireBrouillon<T>(id: string): Promise<T | undefined> {
    if (!valide()) return;
    const cle = `brouillon/${id}`;
    const avant = cartes.get(cle);
    return new Promise((resolve, reject) => {
      const q = db.transaction(TABLE).objectStore(TABLE).get([commandes, cle]);
      q.onsuccess = () => {
        if (!valide()) {
          resolve(undefined);
          return;
        }
        if (avant === cartes.get(cle)) {
          if (q.result) cartes.set(cle, q.result);
          else cartes.delete(cle);
        }
        resolve(q.result?.valeur);
      };
      q.onerror = () => reject(q.error);
    });
  }
  // La comparaison et le retrait partagent la même transaction entre les onglets.
  function acquitterBrouillon(id: string, revision: string) {
    if (!valide()) return;
    const cle = `brouillon/${id}`;
    const correspond = (ligne?: Ligne) =>
      (ligne?.valeur as { revision: string } | undefined)?.revision ===
      revision;
    if (correspond(cartes.get(cle))) cartes.delete(cle);
    return transaction(db, (table) => {
      const q = table.get([commandes, cle]);
      q.onsuccess = () => {
        if (correspond(q.result)) table.delete([commandes, cle]);
      };
    }).catch(() => signaler(true));
  }
  function oublierLectures() {
    if (!valide()) return;
    const lectures = [...cartes.values()].filter(
      (l) => l.espace !== commandes && l.groupe !== "repere",
    );
    for (const ligne of lectures) cartes.delete(ligne.cle);
    void transaction(db, (table) => {
      for (const ligne of lectures) table.delete([ligne.espace, ligne.cle]);
    }).catch(() => signaler(true));
  }
  return {
    espace,
    espaceCommandes: commandes,
    releverBrouillons: () =>
      releverBrouillons(db, commandes, cartes, () => Boolean(valide())),
    prendre,
    ecrire,
    toutes,
    retirer,
    relireBrouillon,
    autorise: () => Boolean(valide()),
    acquitterBrouillon,
    oublierLectures,
    sature,
  };
}
export type CacheDisque = Awaited<ReturnType<typeof ouvrir>>;

async function retirerEspace(ancien?: Appareil, suivant?: Appareil) {
  const espace = espaceDe(ancien);
  if (espace)
    await transaction(await base(), (table) => {
      table.delete(plage(espace));
      const prochain = espaceDe(suivant);
      if (!prochain || espaceOperations(prochain) !== espaceOperations(espace))
        table.delete(plage(espaceOperations(espace)));
    });
}
/** Une expiration verrouille immédiatement les lectures. Seule la saisie en attente
 * reste sur l’appareil pour la prochaine authentification de son propriétaire. */
export async function verrouillerAppareil() {
  const s = connue();
  if (!s || s.expires_at === 0) return;
  const espace = espaceDe(s) as string;
  actif = undefined;
  const contexte = s.contexte.split(".").slice(0, 3).concat("0").join(".");
  localStorage.setItem(
    APPAREIL,
    JSON.stringify({ ...s, address: "", expires_at: 0, contexte }),
  );
  await transaction(await base(), (table) => {
    table.delete(plage(espace));
    const lignes = table.openCursor(plage(espaceOperations(espace)));
    lignes.onsuccess = () => {
      const ligne = lignes.result;
      if (!ligne) return;
      if (ligne.value.groupe !== "brouillon") ligne.delete();
      ligne.continue();
    };
  }).catch(() => {});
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
        if (espaceDe(precedent) !== espace) await retirerEspace(precedent, s);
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
  const precedent = connue();
  const appareil =
    precedent?.expires_at === 0 && proprietaire(precedent) === proprietaire(s)
      ? precedent.appareil
      : crypto.randomUUID();
  return charger({ ...s, appareil }, precedent).catch(() => undefined);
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
  if (!s || s.expires_at === 0) return;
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
