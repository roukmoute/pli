import { createSignal } from "solid-js";
import { ApiError } from "./api";
import {
  envoyerMorceau,
  type PieceJointe,
  retirerPiece,
} from "./brouillons-api";
import { type ElementKdrive, joindreDepuisKdrive } from "./kdrive";
import { type EntreeFichier, joindreCopie, manque } from "./mes-fichiers";

/** Taille d’un morceau : chaque réponse du serveur fait avancer la progression. */
export const MORCEAU = 256 * 1024;
const TYPE = /^[\w.+-]+\/[\w.+-]+$/u;

/**
 * Où en est une pièce : transfert en cours, jointe, transfert annulé ou échoué,
 * à joindre à nouveau après un rechargement, refusée pour sa taille ou faute de place,
 * ou retrait échoué.
 */
export type EtatPiece =
  | "transfert"
  | "complete"
  | "annulee"
  | "echec"
  | "a_rejoindre"
  | "refusee"
  | "pleine"
  | "retrait_echoue";

export interface Piece {
  id: string;
  nom: string;
  type: string;
  taille: number;
  /** Octets que le serveur a reçus. */
  recu: number;
  etat: EtatPiece;
  /** Taille autorisée, quand le serveur a refusé le fichier. */
  tailleMax?: number;
  /** Espace nécessaire et espace libre, quand le quota du compte manquait. */
  necessaire?: number;
  libre?: number;
}

const acces = {
  envoyer: envoyerMorceau,
  retirer: retirerPiece,
  copier: joindreCopie,
  copierKdrive: joindreDepuisKdrive,
};

/** Ce qu’une copie joint : son nom, son type, sa taille, et la demande qui la fait. */
interface Copie {
  nom: string;
  type: string;
  taille: number;
  faire: (brouillon: string, piece: string) => Promise<PieceJointe>;
}

/** Copie d’un fichier de « Mes fichiers ». */
function copieDeMesFichiers(source: EntreeFichier, api: typeof acces): Copie {
  return {
    nom: source.nom,
    type: source.type ?? "application/octet-stream",
    taille: source.taille,
    faire: (brouillon, piece) => api.copier(brouillon, piece, source.id),
  };
}

/** Copie d’un fichier du kDrive lié. */
function copieDeKdrive(element: ElementKdrive, api: typeof acces): Copie {
  return {
    nom: element.nom,
    // kDrive peut annoncer un type vide : comme le serveur à la copie, prendre le type par défaut.
    type: element.media || "application/octet-stream",
    taille: element.taille ?? 0,
    faire: (brouillon, piece) => api.copierKdrive(brouillon, piece, element.id),
  };
}

// Pièce d’un fichier que l’on vient de choisir : rien n’en est encore parti.
function nouvelle(id: string, fichier: File): Piece {
  return {
    id,
    nom: fichier.name,
    type: TYPE.test(fichier.type) ? fichier.type : "application/octet-stream",
    taille: fichier.size,
    recu: 0,
    etat: "transfert",
  };
}

// La pièce telle que le serveur la connaît, quand il refuse un morceau.
function connueDe(erreur: unknown) {
  return (
    erreur instanceof ApiError &&
    erreur.status === 409 &&
    (erreur.details as { piece?: PieceJointe }).piece
  );
}

// Ce que devient une pièce dont le transfert s’arrête : annulé par la personne,
// refusé pour sa taille, ou en échec.
function arret(erreur: unknown, annule: boolean): Partial<Piece> {
  if (annule) return { etat: "annulee" };
  const espace = manque(erreur);
  if (espace) return { etat: "pleine", ...espace };
  if (erreur instanceof ApiError && erreur.status === 413)
    return {
      etat: "refusee",
      tailleMax: (erreur.details as { taille_max?: number } | null)?.taille_max,
    };
  return { etat: "echec" };
}

/**
 * Pièces jointes d’un brouillon. `assurer` fait exister le brouillon sur le serveur
 * avant le premier morceau. Un transfert qui échoue ne touche qu’à sa pièce.
 */
export function creerPieces(
  brouillon: string | (() => string),
  assurer: () => Promise<unknown>,
  api = acces,
) {
  // Lecture directe : un signal ne rend la valeur écrite qu’après son vidage.
  let courantes: Piece[] = [];
  const [liste, publier] = createSignal(courantes);
  const idBrouillon = () =>
    typeof brouillon === "string" ? brouillon : brouillon();
  const fichiers = new Map<string, File>();
  // Fichiers de « Mes fichiers » dont la pièce est une copie : une copie échouée repart d’eux.
  const copies = new Map<string, Copie>();
  const transferts = new Map<string, AbortController>();
  function ecrire(suivantes: Piece[]) {
    courantes = suivantes;
    publier(suivantes);
  }
  function changer(id: string, champs: Partial<Piece>) {
    ecrire(courantes.map((p) => (p.id === id ? { ...p, ...champs } : p)));
  }

  // Envoie le morceau qui commence à la position donnée. Quand il ne suit pas ce
  // que le serveur a reçu, sa réponse dit d’où reprendre.
  async function envoyer(
    piece: Piece,
    fichier: File,
    position: number,
    signal: AbortSignal,
  ): Promise<PieceJointe> {
    try {
      return await api.envoyer(
        idBrouillon(),
        piece,
        fichier.slice(position, position + MORCEAU),
        position,
        signal,
      );
    } catch (erreur) {
      const connue = connueDe(erreur);
      if (connue && connue.recu !== position) return connue;
      throw erreur;
    }
  }

  async function transferer(piece: Piece, fichier: File) {
    const controle = new AbortController();
    transferts.set(piece.id, controle);
    changer(piece.id, { etat: "transfert" });
    try {
      await assurer();
      let position = piece.recu;
      // Un fichier vide demande aussi un envoi : c’est lui qui crée la pièce.
      do {
        const recue = await envoyer(piece, fichier, position, controle.signal);
        position = recue.recu;
        changer(piece.id, { recu: position });
      } while (position < piece.taille);
      changer(piece.id, { etat: "complete" });
    } catch (erreur) {
      changer(piece.id, arret(erreur, controle.signal.aborted));
    }
  }

  async function copier(id: string, source: Copie) {
    changer(id, { etat: "transfert", recu: 0 });
    try {
      await assurer();
      const copiee = await source.faire(idBrouillon(), id);
      changer(id, { ...copiee, etat: "complete" });
    } catch (erreur) {
      changer(id, arret(erreur, false));
    }
  }

  /** Ajoute la pièce de la copie, puis la fait faire au serveur. */
  function joindreCopieDe(source: Copie) {
    const id = crypto.randomUUID();
    copies.set(id, source);
    ecrire([
      ...courantes,
      {
        id,
        nom: source.nom,
        type: source.type,
        taille: source.taille,
        recu: 0,
        etat: "transfert",
      },
    ]);
    return copier(id, source);
  }

  function reprendre(connue: PieceJointe): Piece {
    return {
      ...connue,
      etat: connue.etat === "complete" ? "complete" : "a_rejoindre",
    };
  }
  return {
    liste,
    adopter(connues: PieceJointe[]) {
      ecrire(connues.map(reprendre));
    },
    /** Une sauvegarde relit les pièces distantes. Un transfert de cet onglet
     * conserve ses octets et sa progression, même entre deux morceaux. */
    actualiser(connues: PieceJointe[]) {
      // Une copie de « Mes fichiers » reste aussi locale : la sauvegarde qui fait exister
      // le brouillon la relirait avant que le serveur ne la connaisse.
      const locales = courantes.filter(
        (p) => fichiers.has(p.id) || copies.has(p.id),
      );
      const ids = new Set(locales.map((p) => p.id));
      ecrire([
        ...connues.filter((p) => !ids.has(p.id)).map(reprendre),
        ...locales,
      ]);
    },
    /** Joint des fichiers. Chacun commence son transfert aussitôt. */
    joindre(choisis: Iterable<File>) {
      for (const fichier of choisis) {
        // Le même fichier choisi à nouveau reprend la pièce restée incomplète.
        const attendue = courantes.find(
          (p) =>
            p.etat === "a_rejoindre" &&
            p.nom === fichier.name &&
            p.taille === fichier.size,
        );
        const piece = nouvelle(
          attendue ? attendue.id : crypto.randomUUID(),
          fichier,
        );
        fichiers.set(piece.id, fichier);
        ecrire(
          attendue
            ? courantes.map((p) => (p === attendue ? piece : p))
            : [...courantes, piece],
        );
        void transferer(piece, fichier);
      }
    },
    /** Arrête le transfert en cours. La pièce garde ce que le serveur a reçu. */
    annuler(id: string) {
      transferts.get(id)?.abort();
    },
    /** Reprend le transfert là où le serveur s’est arrêté. */
    /** Joint une copie figée d’un fichier de « Mes fichiers ». */
    copier(source: EntreeFichier) {
      return joindreCopieDe(copieDeMesFichiers(source, api));
    },
    /** Joint une copie figée d’un fichier du kDrive lié. */
    copierKdrive(element: ElementKdrive) {
      return joindreCopieDe(copieDeKdrive(element, api));
    },
    reprendre(id: string) {
      const piece = courantes.find((p) => p.id === id);
      const source = copies.get(id);
      if (piece && source && piece.etat !== "transfert") {
        void copier(id, source);
        return;
      }
      const fichier = fichiers.get(id);
      // Un transfert déjà reparti ne repart pas une seconde fois.
      if (piece && fichier && piece.etat !== "transfert")
        void transferer(piece, fichier);
    },
    /** Retire la pièce du brouillon et du serveur. */
    async retirer(id: string) {
      transferts.get(id)?.abort();
      try {
        await api.retirer(idBrouillon(), id);
      } catch (erreur) {
        // Une pièce refusée ou jamais reçue n’existe pas sur le serveur.
        if (!(erreur instanceof ApiError && erreur.status === 404)) {
          changer(id, { etat: "retrait_echoue" });
          return;
        }
      }
      fichiers.delete(id);
      ecrire(courantes.filter((p) => p.id !== id));
    },
    /** Arrête tous les transferts, à la fermeture de la rédaction. */
    arreter() {
      for (const controle of transferts.values()) controle.abort();
    },
  };
}
export type Pieces = ReturnType<typeof creerPieces>;
