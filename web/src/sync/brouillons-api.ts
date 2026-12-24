import type { Contact } from "./adresses";
import { ApiError, envoyerOctets, requeteDe } from "./api";
import type { Format } from "./identites";

export interface Destinataires {
  to: Contact[];
  cc: Contact[];
  bcc: Contact[];
}
export type ChampAdresses = keyof Destinataires;

/** Ce que l’on écrit dans un brouillon. */
export interface Contenu {
  destinataires: Destinataires;
  objet: string;
  texte: string;
  html: string;
  /** Adresse de l’identité qui signe. Absente, le serveur garde celle du brouillon. */
  identite?: string;
  /** En texte, le brouillon n’a pas de corps HTML. Absent, il s’écrit en HTML. */
  format?: Format;
}

/** Issue de la copie du brouillon dans le dossier Brouillons de la messagerie. */
export type Depot = "en_attente" | "depose" | "refuse" | "sans_dossier";

/** Geste qui prépare un brouillon à partir d’une lettre : il termine la route de l’API. */
export type GenreReponse = "reply" | "reply-all" | "forward" | "forward-eml";

/** Lettre d’origine d’une réponse ou d’un transfert. */
export interface Origine {
  message: string;
  fil: string | null;
  genre: GenreReponse;
}

/** Pièce de la lettre transférée, reprise par référence. */
export interface PieceReprise {
  partie: number;
  nom: string | null;
  mime: string;
  taille: number;
}

/** Fichier joint à un brouillon, tel que le serveur le connaît. */
export interface PieceJointe {
  id: string;
  nom: string;
  type: string;
  taille: number;
  /** Octets déjà reçus : le prochain morceau commence là. */
  recu: number;
  etat: "en_cours" | "complete";
}

export interface Brouillon extends Contenu {
  conflit_de?: string | null;
  id: string;
  version: number;
  identite: string;
  /** Nom affiché de l’identité quand le brouillon l’a prise. */
  nom_identite: string;
  format: Format;
  modifie: number;
  depot: Depot;
  en_reponse_a: string | null;
  references: string[];
  origine: Origine | null;
  pieces_reprises: PieceReprise[];
  pieces: PieceJointe[];
}

export interface ResumeBrouillon {
  conflit_de?: string | null;
  id: string;
  version: number;
  destinataires: Destinataires;
  objet: string;
  extrait: string;
  modifie: number;
  depot: Depot;
}

/** Les brouillons et leurs pièces restent dans la boîte du fil, y compris en vue réunie. */
export function brouillonsDe(compte?: number) {
  const appeler = requeteDe(compte);
  async function listerBrouillons(): Promise<ResumeBrouillon[]> {
    const reponse = await appeler("/drafts");
    return (await reponse.json()).brouillons;
  }

  async function lireBrouillon(id: string): Promise<Brouillon> {
    const reponse = await appeler(`/drafts/${id}`);
    return reponse.json();
  }

  /** Remplace la version lue. Le serveur refuse si une autre a été enregistrée depuis. */
  async function enregistrerBrouillon(
    id: string,
    version: number,
    contenu: Contenu,
    copie = crypto.randomUUID() as string,
  ): Promise<Brouillon> {
    try {
      return await (
        await appeler(`/drafts/${id}`, "PUT", {
          version_attendue: version,
          ...contenu,
        })
      ).json();
    } catch (erreur) {
      if (
        !(erreur instanceof ApiError) ||
        !["brouillon_perime", "brouillon_introuvable"].includes(erreur.code)
      )
        throw erreur;
      // Le même identifiant rend le rejeu sûr si la réponse de création se perd.
      return (
        await appeler(`/drafts/${copie}`, "PUT", {
          version_attendue: 0,
          conflit_de: id,
          ...contenu,
        })
      ).json();
    }
  }

  async function abandonnerBrouillon(id: string): Promise<void> {
    await appeler(`/drafts/${id}`, "DELETE");
  }

  /**
   * Crée, sous l’identifiant donné, le brouillon d’une réponse à la lettre ou de son
   * transfert. Renvoyer la même demande rend le brouillon déjà créé.
   */
  async function preparerReponse(
    message: string,
    genre: GenreReponse,
    id: string,
  ): Promise<Brouillon> {
    const reponse = await appeler(
      `/messages/${encodeURIComponent(message)}/${genre}`,
      "POST",
      { id },
    );
    return reponse.json();
  }

  /**
   * Envoie un morceau de pièce jointe, à partir de la position donnée. Le premier
   * morceau crée la pièce, et la position 0 la recommence. La réponse dit ce que le
   * serveur a reçu.
   */
  async function envoyerMorceau(
    brouillon: string,
    piece: Pick<PieceJointe, "id" | "nom" | "type" | "taille">,
    morceau: Blob,
    position: number,
    signal?: AbortSignal,
  ): Promise<PieceJointe> {
    const reponse = await envoyerOctets(
      `/drafts/${brouillon}/attachments`,
      morceau,
      {
        "Content-Type": piece.type,
        "X-Pli-Piece": piece.id,
        "X-Pli-Nom": encodeURIComponent(piece.nom),
        "X-Pli-Taille": String(piece.taille),
        "X-Pli-Position": String(position),
      },
      signal,
      compte,
    );
    return reponse.json();
  }

  async function retirerPiece(brouillon: string, piece: string): Promise<void> {
    await appeler(`/drafts/${brouillon}/attachments/${piece}`, "DELETE");
  }

  return {
    lister: listerBrouillons,
    lire: lireBrouillon,
    enregistrer: enregistrerBrouillon,
    abandonner: abandonnerBrouillon,
    preparer: preparerReponse,
    envoyerMorceau,
    retirerPiece,
  };
}

export const {
  lister: listerBrouillons,
  lire: lireBrouillon,
  enregistrer: enregistrerBrouillon,
  abandonner: abandonnerBrouillon,
  preparer: preparerReponse,
  envoyerMorceau,
  retirerPiece,
} = brouillonsDe();
