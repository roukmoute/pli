import { createSignal } from "solid-js";
import type { Trousseau } from "../pgp/trousseau";
import { ApiError, request } from "./api";
import type { GenreReponse } from "./brouillons-api";
import type { CacheDisque } from "./cache";
import type { Pile } from "./piles";
import { comparerFils } from "./projection-tri";
import { ressource } from "./ressource";
import type { PageFils, Vue } from "./vues";

export interface Entete {
  id: string;
  objet: string;
  nom: string | null;
  adresse: string | null;
  photo?: string;
  destinataires: { to?: Contact[]; cc?: Contact[]; bcc?: Contact[] };
  date: number;
  non_lu: boolean;
  /** Corbeille qui contient la lettre. Absent d’une copie gardée avant ce champ. */
  dossier_corbeille?: number | null;
  dossier_indesirables?: number;
  pile?: Pile;
  brouillons?: Partial<Record<GenreReponse, string>>;
}
/** Une lettre mise à part ne propose plus sa réponse depuis une autre liste. */
export function dansLeFil(m: Entete) {
  return !m.dossier_corbeille && !m.dossier_indesirables;
}

interface Contact {
  address: string;
  name: string | null;
}
export type ImageMessage =
  | { type: "integree"; partie: number }
  | { type: "distante"; url: string };
/** Pièce d’une lettre reçue. */
export interface PieceRecue {
  nom: string | null;
  mime: string;
  taille: number;
  /** Partie de la lettre qui la contient. Absente d’une copie gardée avant ce champ. */
  partie?: string;
  /** Type sous lequel le serveur la rend : un format actif devient un simple fichier. */
  servi?: string;
}
export interface Contenu {
  html: string;
  images: ImageMessage[];
  pieces: PieceRecue[];
  /** Lettre scellée en PGP/MIME : le navigateur la déchiffre ou en vérifie la signature. */
  pgp?: "chiffre" | "signe";
}
export type Corps =
  | { etat: "disponible"; contenu: Contenu }
  | { etat: "indisponible" };
export interface Lecture {
  fil: string;
  revision: number;
  non_lus: Partial<Record<Vue, boolean>>;
  ouvertures?: Partial<Record<Vue, number>>;
}

export function appliquerLecture(
  page: PageFils,
  vue: Vue,
  lecture: Lecture,
): PageFils {
  const nonLu = lecture.non_lus[vue];
  if (nonLu === undefined || page.revision > lecture.revision) return page;
  const fils = [...page.nouveaux, ...page.deja_vus].map((f) =>
    f.id === lecture.fil
      ? { ...f, non_lu: nonLu, ouverture: lecture.ouvertures?.[vue] }
      : f,
  );
  return {
    ...page,
    nouveaux: fils.filter((f) => f.non_lu).sort(comparerFils),
    deja_vus: fils.filter((f) => !f.non_lu).sort(comparerFils),
  };
}

function cache<T>(
  lire: (id: string) => Promise<T>,
  disque?: CacheDisque,
  groupe: "fil" | "corps" = "fil",
  conservable: (v: T) => boolean = () => true,
) {
  const entries = new Map<string, ReturnType<typeof ressource<T>>>();
  const [revision, changer] = createSignal(Symbol());
  function obtenir(id: string) {
    const existante = entries.get(id);
    if (existante) entries.delete(id);
    const entree =
      existante ||
      ressource(
        () => lire(id),
        undefined,
        disque && {
          copie: disque.prendre<T>(groupe, id),
          sauver: (v) => {
            if (conservable(v)) disque.ecrire(groupe, id, v);
          },
        },
      );
    entries.set(id, entree);
    if (entries.size > 40)
      entries.delete(entries.keys().next().value as string);
    // L'entrée peut naître pendant le rendu. Prévenir ses observateurs après ce rendu.
    if (!existante) queueMicrotask(() => changer(Symbol()));
    return entree;
  }
  return Object.assign(obtenir, {
    // Observer les lettres déjà reçues sans réclamer les corps repliés ni
    // les faire entrer dans le cache à la place des lettres ouvertes.
    connu(id: string) {
      revision();
      return entries.get(id)?.etat();
    },
    invalider: () => {
      // Les composants encore montés gardent cette ressource pendant la reprise.
      for (const entree of entries.values()) entree.invalider();
    },
    oublier(id: string) {
      const retiree = entries.delete(id);
      if (retiree) changer(Symbol());
      return retiree;
    },
  });
}

async function lireEntetes(
  id: string,
  requete: typeof request = request,
): Promise<Entete[]> {
  try {
    return await (await requete(`/threads/${encodeURIComponent(id)}`)).json();
  } catch (cause) {
    // Le serveur confirme que ce fil n’est plus lisible dans le compte.
    if (cause instanceof ApiError && cause.status === 404) return [];
    throw cause;
  }
}

/**
 * Première de ces boîtes de la session où ce fil se lit. Le serveur contrôle chaque
 * essai : une boîte hors de la session, ou un fil d’une autre boîte, est refusé.
 */
export async function boiteDuFil(
  fil: string,
  boites: number[],
): Promise<number | undefined> {
  for (const boite of boites) {
    try {
      const chemin = `/threads/${encodeURIComponent(fil)}` as const;
      const reponse = await request(chemin, "GET", undefined, undefined, boite);
      const entetes: unknown = await reponse.json();
      if (Array.isArray(entetes) && entetes.length) return boite;
    } catch {
      // Refus ou panne : la boîte suivante peut lire ce fil.
    }
  }
  return undefined;
}

export function creerLectures(
  confirmer: (lecture: Lecture) => void,
  disque?: CacheDisque,
  /** Clés OpenPGP de la boîte : le lecteur déchiffre et vérifie avec elles. */
  trousseau?: Trousseau,
  /** Requête de la boîte lue : par défaut, celle de l’onglet. */
  requete: typeof request = request,
) {
  const fil = cache((id) => lireEntetes(id, requete), disque, "fil");
  const corps = cache<Corps>(
    async (id) => (await requete(`/messages/${encodeURIComponent(id)}`)).json(),
    disque,
    "corps",
    (v) => v.etat === "disponible" && v.contenu.html.length <= 262144,
  );
  const enCours = new Map<string, Promise<void>>();
  const revisions = new Map<string, number>();
  let relectureLocale: number | undefined;
  function ouvrir(
    id: string,
    filId: string,
    geste: "open" | "reopen" = "open",
  ) {
    const attente = enCours.get(id);
    if (attente) return attente;
    const ecriture = requete(
      `/messages/${encodeURIComponent(id)}/${geste}`,
      "POST",
    )
      .then(async (r) => {
        const lecture: Lecture = await r.json();
        if (lecture.fil !== filId) throw Error("Fil de lecture incohérent.");
        // Une relecture ne change aucun drapeau. Laisser finir la mise à jour des
        // en-têtes en cours, notamment celle qui apporte le badge de brouillon.
        if (geste === "open")
          fil(filId).corriger((liste) =>
            liste.map((m) => (m.id === id ? { ...m, non_lu: false } : m)),
          );
        else relectureLocale = lecture.revision;
        const derniere = revisions.get(filId);
        if (derniere === undefined || lecture.revision > derniere) {
          revisions.set(filId, lecture.revision);
          confirmer(lecture);
        }
      })
      .finally(() => enCours.delete(id));
    enCours.set(id, ecriture);
    return ecriture;
  }
  let filAffiche: string | undefined;
  function consulter(id: string) {
    filAffiche = id;
    void fil(id).charger();
    return () => {
      if (filAffiche === id) filAffiche = undefined;
    };
  }
  async function actualiserFils(
    ids: string[],
    lot?: { depuis: number; revision: number },
  ) {
    // L’écho d’une relecture ne change que le classement, déjà appliqué aux listes.
    // Un lot plus large peut aussi contenir une réponse ou un changement de drapeau.
    if (
      lot &&
      lot.revision === relectureLocale &&
      lot.depuis + 1 === lot.revision
    )
      return;
    // Seul le fil encore ouvert a besoin d’en-têtes sur le réseau.
    for (const id of ids) if (id !== filAffiche) fil.oublier(id);
    if (filAffiche && ids.includes(filAffiche))
      await fil(filAffiche).recharger();
  }
  function invalider() {
    fil.invalider();
    corps.invalider();
    if (filAffiche) void fil(filAffiche).charger();
  }
  // Un corps préchargé rejoint le cache sans marquer sa lettre lue. Le serveur refuse
  // un courrier trop gros, qui attendra que l’utilisateur l’ouvre.
  async function precharger(id: string, signal: AbortSignal) {
    const entree = corps(id);
    if (entree.aJour()) return;
    const reponse = await requete(
      `/messages/${encodeURIComponent(id)}?prechargement=1`,
      "GET",
      undefined,
      signal,
    );
    const lu: Corps = await reponse.json();
    if (lu.etat === "disponible") entree.recevoir(lu);
  }
  return {
    /** Requête de la boîte lue, pour ce qui se lit encore de ses lettres. */
    requete,
    trousseau,
    fil,
    corps,
    ouvrir,
    consulter,
    actualiserFils,
    invalider,
    precharger,
  };
}
export type Lectures = ReturnType<typeof creerLectures>;

/** Images intégrées au message, disponibles même si une autre partie du MIME manque. */
export async function imagesIntegrees(
  id: string,
  contenu: Contenu,
  signal?: AbortSignal,
  /** Requête de la boîte de la lettre : par défaut, celle de l’onglet. */
  requete: typeof request = request,
) {
  const parties = new Set(
    contenu.images.flatMap((i) => (i.type === "integree" ? [i.partie] : [])),
  );
  const resultats = await Promise.allSettled(
    [...parties].map(
      async (partie) =>
        [partie, await imageIntegree(id, partie, signal, requete)] as const,
    ),
  );
  return new Map(
    resultats.flatMap((r) => (r.status === "fulfilled" ? [r.value] : [])),
  );
}

/**
 * Lit une pièce reçue au fil de son arrivée. `progression` reçoit le nombre
 * d’octets déjà reçus ; le signal interrompt la lecture.
 */
export async function lirePiece(
  id: string,
  piece: Required<Pick<PieceRecue, "partie" | "servi">>,
  progression: (recus: number) => void,
  signal?: AbortSignal,
): Promise<Blob> {
  const reponse = await request(
    `/messages/${encodeURIComponent(id)}/parts/${encodeURIComponent(piece.partie)}`,
    "GET",
    undefined,
    signal,
  );
  const lecteur = (reponse.body as ReadableStream<Uint8Array>).getReader();
  const morceaux: Uint8Array[] = [];
  let recus = 0;
  for (let lu = await lecteur.read(); !lu.done; lu = await lecteur.read()) {
    morceaux.push(lu.value);
    recus += lu.value.length;
    progression(recus);
  }
  return new Blob(morceaux as BlobPart[], { type: piece.servi });
}

export async function imageIntegree(
  id: string,
  partie: number,
  signal?: AbortSignal,
  requete: typeof request = request,
): Promise<string> {
  const response = await requete(
    `/messages/${encodeURIComponent(id)}/images/${partie}`,
    "GET",
    undefined,
    signal,
  );
  return donneesImage(await response.blob());
}

export function donneesImage(blob: Blob): Promise<string> {
  if (
    !["image/png", "image/jpeg", "image/gif", "image/webp"].includes(blob.type)
  )
    throw Error("Format d’image indisponible.");
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
