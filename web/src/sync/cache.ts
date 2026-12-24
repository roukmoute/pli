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
/**
 * Ordre d’éviction au-delà du budget : les lectures d’abord, puis les listes.
 * Les brouillons, les opérations en attente et la révision appliquée n’y figurent pas.
 */
const EVICTION: Partial<Record<Groupe, number>> = {
  corps: 0,
  fil: 0,
  redaction: 0,
  vue: 1,
  repere: 1,
};
/** Le cache prend une part du quota annoncé par le navigateur, sous ce plafond. */
const PLAFOND = 20 * 1024 * 1024;
const PART_DU_QUOTA = 0.1;
export interface Copie<T> {
  valeur: T;
  date: number;
}
interface Ligne extends Copie<unknown> {
  cle: string;
  groupe: Groupe;
  espace: string;
  /** Longueur de la copie sérialisée, mesurée à son écriture ou à sa lecture. */
  taille: number;
}

function mesurer(valeur: unknown) {
  try {
    const texte = JSON.stringify(valeur);
    return typeof texte === "string" ? texte.length : 0;
  } catch {
    return 0;
  }
}
export function budgetDuQuota(quota?: number) {
  return quota ? Math.min(PLAFOND, quota * PART_DU_QUOTA) : PLAFOND;
}
async function budgetDuNavigateur() {
  try {
    return budgetDuQuota((await navigator.storage.estimate()).quota);
  } catch {
    return PLAFOND;
  }
}
const rang = (ligne: Ligne) => EVICTION[ligne.groupe] as number;
/**
 * Un quota plein fait libérer les lectures et les listes, puis retenter une fois
 * l’écriture avec leur effacement.
 */
async function ecrireMalgreQuota(
  ecrire: (liberees: Ligne[]) => Promise<void>,
  liberer: () => Ligne[],
  annoncer: () => void,
) {
  try {
    await ecrire([]);
  } catch (erreur) {
    if (
      !(erreur instanceof DOMException && erreur.name === "QuotaExceededError")
    )
      throw erreur;
    annoncer();
    await ecrire(liberer());
  }
}
/**
 * Retire de la mémoire les copies à effacer pour revenir sous le budget, des plus
 * anciennes aux plus récentes, et les rend. La copie qui vient d’être écrite reste.
 */
function evincer(cartes: Map<string, Ligne>, budget: number, gardee: string) {
  const lectures = [...cartes.values()].filter((l) => l.groupe in EVICTION);
  let volume = 0;
  for (const ligne of lectures) volume += ligne.taille;
  const parties: Ligne[] = [];
  const candidates = lectures
    .filter((l) => l.cle !== gardee)
    .sort((a, b) => rang(a) - rang(b) || a.date - b.date);
  for (const ligne of candidates) {
    if (volume <= budget) break;
    cartes.delete(ligne.cle);
    volume -= ligne.taille;
    parties.push(ligne);
  }
  return parties;
}
let instance: Promise<IDBDatabase> | undefined;
let actif: { espace: string; cache: Promise<CacheDisque> } | undefined;
// La page a dû créer la base : elle n’existait pas ou plus sur cet appareil.
let creee = false;

function base() {
  if (!instance)
    instance = new Promise<IDBDatabase>((resolve, reject) => {
      const demande = indexedDB.open(NOM, VERSION);
      demande.onupgradeneeded = (e) => {
        creee = e.oldVersion === 0;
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

type Autorisation = Session & { contexte: string };
type Appareil = Autorisation & {
  appareil: string;
  liees?: Record<string, Autorisation>;
};
function boites(s: Appareil): Record<string, Autorisation> {
  const { liees, appareil: _, ...active } = s;
  return { ...liees, [s.account_id]: active };
}
function reconnue(s: Appareil, id: number): Appareil | undefined {
  if (s.account_id === id) return s;
  const boite = s.liees?.[id];
  if (boite) return { ...boite, appareil: s.appareil };
}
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
function espaceAutorise(espace: string) {
  const s = connue();
  if (!s || !autorisee(s) || actif?.espace !== espace) return false;
  const permission = reconnue(s, Number(espace.split(".")[1]));
  return permission && autorisee(permission) && espaceDe(permission) === espace;
}

async function ouvrir(espace: string, connu: boolean) {
  const commandes = espaceOperations(espace);
  const db = await base();
  // Recréée pour un appareil déjà connu, la base a été vidée par le navigateur.
  const evince = connu && creee;
  creee = false;
  const cartes = new Map<string, Ligne>();
  const [lues, ecrites, budget] = await Promise.all([
    lignes(db, plage(espace)),
    lignes(db, plage(commandes)),
    budgetDuNavigateur(),
  ]);
  for (const ligne of [...lues, ...ecrites].sort((a, b) => a.date - b.date))
    cartes.set(ligne.cle, { ...ligne, taille: mesurer(ligne.valeur) });
  const [sature, signaler] = createSignal(false);
  const [plein, annoncerPlein] = createSignal(false);
  const valide = () => espaceAutorise(espace);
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
      taille: mesurer(valeur),
    };
    cartes.delete(cle);
    cartes.set(cle, ligne);
    const famille = [...cartes.values()].filter((c) => c.groupe === groupe);
    const parties = famille.length > LIMITES[groupe] ? [famille[0]] : [];
    for (const ancienne of parties) cartes.delete(ancienne.cle);
    parties.push(...evincer(cartes, budget, cle));
    const enregistrer = (liberees: Ligne[]) =>
      transaction(db, (table) => {
        for (const partie of [...parties, ...liberees])
          table.delete([partie.espace, partie.cle]);
        table.put(ligne);
      });
    return ecrireMalgreQuota(
      enregistrer,
      () => evincer(cartes, 0, cle),
      () => annoncerPlein(true),
    ).then(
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
    /** Le navigateur a refusé une écriture faute de place : les lectures sont libérées. */
    plein,
    /** Le navigateur a effacé les copies de cet appareil depuis sa dernière ouverture. */
    evince,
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
  actif = undefined;
  const permissions = boites(s);
  for (const boite of Object.values(permissions)) {
    boite.address = "";
    boite.expires_at = 0;
    boite.contexte = boite.contexte
      .split(".")
      .slice(0, 3)
      .concat("0")
      .join(".");
  }
  const principale = permissions[s.account_id];
  delete permissions[s.account_id];
  localStorage.setItem(
    APPAREIL,
    JSON.stringify({ ...principale, appareil: s.appareil, liees: permissions }),
  );
  for (const autorisation of Object.values(boites(s))) {
    const espace = espaceDe({
      ...autorisation,
      appareil: s.appareil,
    }) as string;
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
}
/** L’appareil est-il retenu comme appareil de confiance de la session ? */
export function appareilDeConfiance() {
  return connue() !== undefined;
}
export async function effacerAppareil() {
  const precedent = connue();
  actif = undefined;
  try {
    localStorage.removeItem(APPAREIL);
  } catch {
    return;
  }
  if (precedent)
    await Promise.all(
      Object.values(boites(precedent)).map((s) =>
        retirerEspace({ ...s, appareil: precedent.appareil }).catch(() => {}),
      ),
    );
}

async function charger(s: Appareil, precedent?: Appareil, racine = s) {
  const espace = espaceDe(s) as string;
  // Un nouvel appareil de confiance n’a encore rien laissé dans la base.
  const connu = connue() !== undefined;
  localStorage.setItem(APPAREIL, JSON.stringify(racine));
  if (actif?.espace !== espace) {
    actif = {
      espace,
      cache: (async () => {
        if (espaceDe(precedent) !== espace) await retirerEspace(precedent, s);
        return ouvrir(espace, connu);
      })(),
    };
  }
  const cache = await actif.cache;
  return cache.autorise() ? cache : undefined;
}
export async function choisirAppareil(s: Session, confiance: boolean) {
  if (!confiance || !autorisee(s)) {
    await effacerAppareil();
    return;
  }
  const precedent = connue();
  const reprise =
    precedent?.expires_at === 0 &&
    precedent.contexte.split(".")[0] === s.contexte.split(".")[0]
      ? precedent
      : undefined;
  if (precedent && !reprise) await effacerAppareil();
  const permissions = reprise ? boites(reprise) : {};
  delete permissions[s.account_id];
  return charger(
    {
      ...s,
      appareil: reprise ? reprise.appareil : crypto.randomUUID(),
      liees: permissions,
    },
    reprise && reconnue(reprise, s.account_id),
  ).catch(() => undefined);
}
/** Seule une sélection confirmée par le serveur étend le consentement à une autre boîte. */
export async function basculerAppareil(s: Session) {
  const racine = connue();
  if (
    !racine ||
    !autorisee(racine) ||
    !autorisee(s) ||
    racine.contexte.split(".")[0] !== s.contexte.split(".")[0]
  )
    return;
  return activerBoite(racine, s);
}

function activerBoite(racine: Appareil, s: Autorisation) {
  const permissions = boites(racine);
  delete permissions[s.account_id];
  const prochaine = { ...s, appareil: racine.appareil, liees: permissions };
  return charger(prochaine, reconnue(racine, s.account_id), prochaine).catch(
    () => undefined,
  );
}

export async function oublierBoite(id: number) {
  const racine = connue();
  if (!racine) return;
  const retiree = reconnue(racine, id);
  if (!retiree) return;
  const permissions = boites(racine);
  delete permissions[id];
  const suivante =
    racine.account_id === id
      ? Object.values(permissions)[0]
      : permissions[racine.account_id];
  if (!suivante) return effacerAppareil();
  delete permissions[suivante.account_id];
  localStorage.setItem(
    APPAREIL,
    JSON.stringify({
      ...suivante,
      appareil: racine.appareil,
      liees: permissions,
    }),
  );
  await retirerEspace(retiree);
}

export async function confirmerAppareil(s: Session) {
  const racine = connue();
  if (!racine) return;
  const precedent = reconnue(racine, s.account_id);
  if (
    !autorisee(s) ||
    !precedent ||
    proprietaire(s) !== proprietaire(precedent)
  ) {
    await effacerAppareil();
    return;
  }
  // Une boîte liée peut être la seule à rester ouverte. La placer en tête
  // quand elle prolonge la session, sans étendre les autres autorisations.
  if (racine.account_id !== s.account_id && s.expires_at > racine.expires_at)
    return activerBoite(racine, s);
  const confirme = { ...s, appareil: racine.appareil };
  const suivante =
    racine.account_id === s.account_id
      ? { ...racine, ...confirme }
      : { ...racine, liees: { ...racine.liees, [s.account_id]: s } };
  return charger(confirme, precedent, suivante).catch(() => undefined);
}
// Le serveur confirme le compte et la révision de tri avec le document HTML.
// Un navigateur sans Server-Timing attend la confirmation par GET /session.
export async function reprendreAppareil(demande?: number) {
  const s = connue();
  if (!s || s.expires_at === 0) return;
  const navigation = performance.getEntriesByType?.("navigation")[0] as
    | PerformanceNavigationTiming
    | undefined;
  const contexte = navigation?.serverTiming?.find(
    (m) => m.name === "pli",
  )?.description;
  if (!contexte) return;
  const id = Number(contexte.split(".")[1]);
  if (demande !== undefined && demande !== id) return;
  const boite = reconnue(s, id);
  if (!boite) return;
  const session = {
    ...boite,
    contexte,
    expires_at: Number(contexte.split(".")[3]),
  };
  if (!autorisee(session) || proprietaire(session) !== proprietaire(boite))
    return;
  const cache = await confirmerAppareil(session);
  if (cache) return { session, cache };
}
