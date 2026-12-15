import { createRoot, flush } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import type { PieceJointe } from "./brouillons-api";
import { creerPieces, MORCEAU } from "./pieces";

const BROUILLON = "0190a1b2-0000-7000-8000-0000000000a5";
type Declaree = Pick<PieceJointe, "id" | "nom" | "type" | "taille">;

function fichier(nom: string, taille: number, type = "application/pdf") {
  return new File([new Uint8Array(taille)], nom, { type });
}

// Ce que le serveur rend d’une pièce qui a reçu `recu` octets.
function recue(piece: Declaree, recu: number): PieceJointe {
  return {
    id: piece.id,
    nom: piece.nom,
    type: piece.type,
    taille: piece.taille,
    recu,
    etat: recu === piece.taille ? "complete" : "en_cours",
  };
}

interface Attente {
  piece: Declaree;
  position: number;
  taille: number;
  accepter: () => void;
  repondre: (piece: PieceJointe) => void;
  refuser: (erreur: unknown) => void;
}

// Serveur simulé : chaque morceau attend que le test y réponde. Un transfert annulé
// échoue comme dans le navigateur.
function banc() {
  const attentes: Attente[] = [];
  const assurer = vi.fn(async () => {});
  const envoyer = vi.fn(
    (
      _brouillon: string,
      piece: Declaree,
      morceau: Blob,
      position: number,
      signal?: AbortSignal,
    ) =>
      new Promise<PieceJointe>((resolve, reject) => {
        signal?.addEventListener("abort", () =>
          reject(new DOMException("Transfert annulé.", "AbortError")),
        );
        attentes.push({
          piece,
          position,
          taille: morceau.size,
          accepter: () => resolve(recue(piece, position + morceau.size)),
          repondre: resolve,
          refuser: reject,
        });
      }),
  );
  const retirer = vi.fn(async (_brouillon: string, _piece: string) => {});
  const copier = vi.fn(
    async (_brouillon: string, piece: string, _fichier: string) =>
      ({
        id: piece,
        nom: "devis.txt",
        type: "text/plain",
        taille: 5,
        recu: 5,
        etat: "complete",
      }) as PieceJointe,
  );
  const copierKdrive = vi.fn(
    async (_brouillon: string, piece: string, _fichier: number) =>
      ({
        id: piece,
        nom: "notes.txt",
        type: "text/plain",
        taille: 16,
        recu: 16,
        etat: "complete",
      }) as PieceJointe,
  );
  let fin!: () => void;
  const pieces = createRoot((dispose) => {
    fin = dispose;
    return creerPieces(BROUILLON, assurer, {
      envoyer,
      retirer,
      copier,
      copierKdrive,
    });
  });
  // Répond au morceau en attente, puis laisse le transfert avancer.
  const suite = async (repondre: (attente: Attente) => void) => {
    const attente = attentes.shift();
    if (!attente) throw new Error("aucun morceau en attente");
    repondre(attente);
    await tourner();
  };
  const etats = () =>
    pieces.liste().map((piece) => [piece.nom, piece.etat, piece.recu]);
  return {
    attentes,
    assurer,
    envoyer,
    retirer,
    copier,
    copierKdrive,
    pieces,
    suite,
    etats,
    fin,
  };
}

async function tourner() {
  for (let tour = 0; tour < 12; tour++) await Promise.resolve();
  flush();
}

describe("creerPieces", () => {
  it("envoie le fichier par morceaux, à la suite de ce que le serveur a reçu", async () => {
    const { attentes, assurer, envoyer, pieces, suite, etats, fin } = banc();
    const taille = 2 * MORCEAU + 100;
    pieces.joindre([fichier("plan.pdf", taille)]);
    flush();
    expect(etats()).toEqual([["plan.pdf", "transfert", 0]]);
    // Le brouillon existe avant le premier morceau.
    expect(envoyer).not.toHaveBeenCalled();
    await tourner();
    expect(assurer).toHaveBeenCalledTimes(1);
    const [id] = pieces.liste().map((piece) => piece.id);
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(attentes[0].piece).toMatchObject({
      id,
      nom: "plan.pdf",
      type: "application/pdf",
      taille,
    });
    expect(envoyer.mock.calls[0][0]).toBe(BROUILLON);
    const envois: [number, number][] = [];
    for (const recu of [MORCEAU, 2 * MORCEAU]) {
      envois.push([attentes[0].position, attentes[0].taille]);
      await suite((attente) => attente.accepter());
      expect(etats()).toEqual([["plan.pdf", "transfert", recu]]);
    }
    envois.push([attentes[0].position, attentes[0].taille]);
    await suite((attente) => attente.accepter());
    expect(envois).toEqual([
      [0, MORCEAU],
      [MORCEAU, MORCEAU],
      [2 * MORCEAU, 100],
    ]);
    expect(etats()).toEqual([["plan.pdf", "complete", taille]]);
    expect(envoyer).toHaveBeenCalledTimes(3);
    expect(attentes).toEqual([]);
    fin();
  });

  it("joint un fichier vide et donne un type par défaut", async () => {
    const { attentes, pieces, suite, etats, fin } = banc();
    pieces.joindre([
      fichier("vide.txt", 0, "text/plain"),
      fichier("sans-type", 3, ""),
      fichier("étrange", 3, "pas un type"),
    ]);
    await tourner();
    expect(
      attentes.map(({ piece, position, taille }) => [
        piece.type,
        position,
        taille,
      ]),
    ).toEqual([
      ["text/plain", 0, 0],
      ["application/octet-stream", 0, 3],
      ["application/octet-stream", 0, 3],
    ]);
    for (let piece = 0; piece < 3; piece++)
      await suite((attente) => attente.accepter());
    expect(etats()).toEqual([
      ["vide.txt", "complete", 0],
      ["sans-type", "complete", 3],
      ["étrange", "complete", 3],
    ]);
    fin();
  });

  it("reprend là où le serveur dit s’être arrêté", async () => {
    const { attentes, pieces, suite, etats, fin } = banc();
    const taille = 3 * MORCEAU;
    pieces.joindre([fichier("plan.pdf", taille)]);
    await tourner();
    // Le serveur a déjà deux morceaux : sa réponse dit d’où poursuivre.
    await suite(({ piece, refuser }) =>
      refuser(
        new ApiError(409, "position_inattendue", "Décalé.", {
          piece: recue(piece, 2 * MORCEAU),
        }),
      ),
    );
    expect(etats()).toEqual([["plan.pdf", "transfert", 2 * MORCEAU]]);
    expect(attentes[0].position).toBe(2 * MORCEAU);
    await suite((attente) => attente.accepter());
    expect(etats()).toEqual([["plan.pdf", "complete", taille]]);

    // Un refus qui ne fait pas avancer arrête le transfert au lieu de le rejouer sans fin.
    for (const corps of [undefined, "position"] as const) {
      pieces.joindre([fichier(`bloque-${corps}.pdf`, taille)]);
      await tourner();
      await suite(({ piece, position, refuser }) =>
        refuser(
          new ApiError(
            409,
            "position_inattendue",
            "Décalé.",
            corps ? { piece: recue(piece, position) } : null,
          ),
        ),
      );
      expect(etats().at(-1)).toEqual([`bloque-${corps}.pdf`, "echec", 0]);
      expect(attentes).toEqual([]);
    }
    fin();
  });

  it("annule un transfert puis le reprend sans renvoyer ce qui est arrivé", async () => {
    const { attentes, envoyer, pieces, suite, etats, fin } = banc();
    const taille = 3 * MORCEAU;
    pieces.joindre([fichier("plan.pdf", taille)]);
    await tourner();
    await suite((attente) => attente.accepter());
    const [{ id }] = pieces.liste();
    // Annuler une pièce inconnue ou sans transfert ne fait rien.
    expect(() => pieces.annuler("inconnue")).not.toThrow();
    pieces.annuler(id);
    await tourner();
    expect(etats()).toEqual([["plan.pdf", "annulee", MORCEAU]]);
    expect(envoyer.mock.calls.at(-1)?.[4]?.aborted).toBe(true);
    attentes.length = 0;

    // Deux demandes de reprise rapprochées ne lancent qu’un transfert.
    pieces.reprendre(id);
    pieces.reprendre(id);
    pieces.reprendre("inconnue");
    await tourner();
    expect(attentes.map((attente) => attente.position)).toEqual([MORCEAU]);
    expect(etats()).toEqual([["plan.pdf", "transfert", MORCEAU]]);
    await suite((attente) => attente.accepter());
    await suite((attente) => attente.accepter());
    expect(etats()).toEqual([["plan.pdf", "complete", taille]]);
    fin();
  });

  it("garde les autres pièces quand un transfert échoue, puis le reprend", async () => {
    const { attentes, assurer, pieces, suite, etats, fin } = banc();
    pieces.joindre([fichier("un.pdf", 2 * MORCEAU), fichier("deux.pdf", 10)]);
    await tourner();
    await suite((attente) => attente.accepter());
    await suite((attente) => attente.accepter());
    expect(etats()).toEqual([
      ["un.pdf", "transfert", MORCEAU],
      ["deux.pdf", "complete", 10],
    ]);
    await suite((attente) => attente.refuser(new TypeError("réseau")));
    expect(etats()).toEqual([
      ["un.pdf", "echec", MORCEAU],
      ["deux.pdf", "complete", 10],
    ]);
    // Seul un refus de position dit d’où reprendre : une panne arrête le transfert,
    // même si sa réponse décrit la pièce.
    pieces.reprendre(pieces.liste()[0].id);
    await tourner();
    await suite(({ piece, refuser }) =>
      refuser(
        new ApiError(503, "database_unavailable", "Indisponible.", {
          piece: recue(piece, 0),
        }),
      ),
    );
    expect(etats()[0]).toEqual(["un.pdf", "echec", MORCEAU]);
    expect(attentes).toEqual([]);
    pieces.reprendre(pieces.liste()[0].id);
    await tourner();
    expect(attentes[0].position).toBe(MORCEAU);
    await suite((attente) => attente.accepter());
    expect(etats()[0]).toEqual(["un.pdf", "complete", 2 * MORCEAU]);
    expect(assurer).toHaveBeenCalledTimes(4);
    fin();
  });

  it("signale un fichier refusé pour sa taille, avec la taille autorisée", async () => {
    const { pieces, suite, fin } = banc();
    pieces.joindre([fichier("gros.zip", 10), fichier("autre.zip", 10)]);
    await tourner();
    await suite((attente) =>
      attente.refuser(
        new ApiError(413, "piece_trop_grosse", "Trop gros.", {
          taille_max: 1_048_576,
        }),
      ),
    );
    // Sans détail dans la réponse, le refus est annoncé sans taille.
    await suite((attente) =>
      attente.refuser(
        new ApiError(413, "http_error", "Erreur HTTP 413.", null),
      ),
    );
    expect(
      pieces.liste().map((piece) => [piece.etat, piece.tailleMax]),
    ).toEqual([
      ["refusee", 1_048_576],
      ["refusee", undefined],
    ]);
    fin();
  });

  it("signale un fichier refusé faute de place, avec l’espace nécessaire et libre", async () => {
    const { attentes, pieces, fin } = banc();
    pieces.joindre([fichier("plan.pdf", 10)]);
    await tourner();
    attentes[0].refuser(
      new ApiError(507, "quota_depasse", "Plein.", {
        code: "quota_depasse",
        necessaire: 10,
        libre: 4,
      }),
    );
    await tourner();
    expect(pieces.liste()[0]).toMatchObject({
      etat: "pleine",
      necessaire: 10,
      libre: 4,
    });
    // L’espace libéré, la pièce repart du serveur.
    pieces.reprendre(pieces.liste()[0].id);
    await tourner();
    expect(attentes[1].position).toBe(0);
    fin();
  });

  it("joint une copie figée d’un fichier de Mes fichiers, et la reprend après un refus", async () => {
    const { assurer, copier, pieces, etats, fin } = banc();
    const source = {
      id: "f1",
      genre: "fichier",
      nom: "devis.txt",
      version: 1,
      type: "text/plain",
      taille: 5,
      modifie: 0,
    } as const;
    const copie = pieces.copier(source);
    flush();
    expect(etats()).toEqual([["devis.txt", "transfert", 0]]);
    expect(pieces.liste()[0].type).toBe("text/plain");
    await copie;
    flush();
    expect(assurer).toHaveBeenCalledTimes(1);
    const [premiere] = pieces.liste();
    expect(copier).toHaveBeenCalledWith(BROUILLON, premiere.id, "f1");
    expect(etats()).toEqual([["devis.txt", "complete", 5]]);
    copier.mockRejectedValueOnce(
      new ApiError(507, "quota_depasse", "Plein.", { necessaire: 5, libre: 2 }),
    );
    await pieces.copier({
      ...source,
      id: "f2",
      nom: "plan.txt",
      type: undefined,
    });
    flush();
    const refusee = pieces.liste()[1];
    expect(refusee).toMatchObject({
      nom: "plan.txt",
      type: "application/octet-stream",
      etat: "pleine",
      necessaire: 5,
      libre: 2,
    });
    pieces.reprendre(refusee.id);
    await tourner();
    expect(copier).toHaveBeenLastCalledWith(BROUILLON, refusee.id, "f2");
    expect(pieces.liste()[1].etat).toBe("complete");
    // Une copie en cours ne repart pas une seconde fois.
    copier.mockImplementationOnce(() => new Promise(() => {}));
    void pieces.copier({ ...source, id: "f3", nom: "lent.txt" });
    flush();
    const lente = pieces.liste()[2];
    pieces.reprendre(lente.id);
    await tourner();
    expect(copier.mock.calls.filter(([, id]) => id === lente.id)).toHaveLength(
      1,
    );
    fin();
  });

  it("joint une copie figée d’un fichier du kDrive, et la reprend après un échec", async () => {
    const { assurer, copierKdrive, pieces, etats, fin } = banc();
    const element = {
      id: 4,
      nom: "notes.txt",
      dossier: false,
      taille: 16,
      media: null,
      signale: false,
    };
    copierKdrive.mockRejectedValueOnce(new TypeError("réseau coupé"));
    await pieces.copierKdrive(element);
    flush();
    const [piece] = pieces.liste();
    expect(piece).toMatchObject({
      nom: "notes.txt",
      type: "application/octet-stream",
      taille: 16,
      etat: "echec",
    });
    expect(assurer).toHaveBeenCalledTimes(1);
    expect(copierKdrive).toHaveBeenCalledWith(BROUILLON, piece.id, 4);
    pieces.reprendre(piece.id);
    await tourner();
    expect(copierKdrive).toHaveBeenCalledTimes(2);
    expect(etats()).toEqual([["notes.txt", "complete", 16]]);
    // Sans taille connue, la pièce prend celle que rend le serveur.
    await pieces.copierKdrive({ ...element, id: 7, taille: null });
    flush();
    expect(pieces.liste()[1].taille).toBe(16);
    // Sans taille ni type valable, la pièce provisoire prend 0 octet et le type par défaut.
    copierKdrive.mockRejectedValueOnce(new TypeError("réseau coupé"));
    await pieces.copierKdrive({ ...element, id: 8, taille: null, media: "" });
    flush();
    expect(pieces.liste()[2]).toMatchObject({
      type: "application/octet-stream",
      taille: 0,
      etat: "echec",
    });
    fin();
  });

  it("garde une copie en cours quand une sauvegarde relit les pièces du serveur", async () => {
    const { copier, pieces, etats, fin } = banc();
    let repondre!: (piece: PieceJointe) => void;
    copier.mockImplementationOnce(
      (_brouillon, piece) =>
        new Promise((resolve) => {
          repondre = (copiee) => resolve({ ...copiee, id: piece });
        }),
    );
    const copie = pieces.copier({
      id: "f1",
      genre: "fichier",
      nom: "devis.txt",
      version: 1,
      type: "text/plain",
      taille: 5,
      modifie: 0,
    });
    await tourner();
    // La sauvegarde qui crée le brouillon ne connaît pas encore la copie.
    pieces.actualiser([]);
    flush();
    expect(etats()).toEqual([["devis.txt", "transfert", 0]]);
    const [enCours] = pieces.liste();
    repondre({
      id: enCours.id,
      nom: "devis.txt",
      type: "text/plain",
      taille: 5,
      recu: 5,
      etat: "complete",
    });
    await copie;
    flush();
    expect(etats()).toEqual([["devis.txt", "complete", 5]]);
    // Connue du serveur, la copie n’y figure qu’une fois.
    const connue: PieceJointe = {
      id: enCours.id,
      nom: "devis.txt",
      type: "text/plain",
      taille: 5,
      recu: 5,
      etat: "complete",
    };
    pieces.actualiser([connue]);
    flush();
    expect(etats()).toEqual([["devis.txt", "complete", 5]]);
    fin();
  });

  it("retire une pièce du serveur et signale un retrait qui échoue", async () => {
    const { retirer, pieces, suite, etats, fin } = banc();
    pieces.joindre([fichier("un.pdf", 10), fichier("deux.pdf", 10)]);
    await tourner();
    await suite((attente) => attente.accepter());
    const [un, deux] = pieces.liste().map((piece) => piece.id);
    // La seconde pièce est retirée pendant son transfert, qui s’arrête.
    await pieces.retirer(deux);
    flush();
    await tourner();
    expect(etats()).toEqual([["un.pdf", "complete", 10]]);
    expect(retirer.mock.calls).toEqual([[BROUILLON, deux]]);

    for (const panne of [
      new ApiError(503, "database_unavailable", "Indisponible."),
      new TypeError("réseau"),
    ]) {
      retirer.mockRejectedValueOnce(panne);
      await pieces.retirer(un);
      flush();
      expect(etats()).toEqual([["un.pdf", "retrait_echoue", 10]]);
    }
    // Une pièce que le serveur ne connaît pas est retirée sans erreur.
    retirer.mockRejectedValueOnce(
      new ApiError(404, "piece_introuvable", "Introuvable."),
    );
    await pieces.retirer(un);
    flush();
    expect(etats()).toEqual([]);
    expect(retirer).toHaveBeenCalledTimes(4);
    fin();
  });

  it("reprend les pièces du serveur et signale celles à joindre à nouveau", async () => {
    const { attentes, retirer, pieces, suite, etats, fin } = banc();
    const connue = (id: string, nom: string, recu: number) =>
      recue({ id, nom, type: "application/pdf", taille: 500 }, recu);
    pieces.adopter([
      connue("p1", "jointe.pdf", 500),
      connue("p2", "coupee.pdf", 200),
    ]);
    flush();
    expect(etats()).toEqual([
      ["jointe.pdf", "complete", 500],
      ["coupee.pdf", "a_rejoindre", 200],
    ]);
    // Sans le fichier, rien ne peut reprendre.
    pieces.reprendre("p2");
    await tourner();
    expect(attentes).toEqual([]);

    // Seul le même fichier, par son nom et sa taille, reprend la pièce incomplète.
    pieces.joindre([
      fichier("coupee.pdf", 400),
      fichier("autre.pdf", 500),
      fichier("jointe.pdf", 500),
    ]);
    await tourner();
    expect(pieces.liste().map((piece) => piece.nom)).toEqual([
      "jointe.pdf",
      "coupee.pdf",
      "coupee.pdf",
      "autre.pdf",
      "jointe.pdf",
    ]);
    expect(new Set(pieces.liste().map((piece) => piece.id)).size).toBe(5);
    attentes.length = 0;
    pieces.joindre([fichier("coupee.pdf", 500)]);
    await tourner();
    expect(pieces.liste()).toHaveLength(5);
    // Elle garde son identifiant et recommence du début.
    expect([attentes[0].piece.id, attentes[0].position]).toEqual(["p2", 0]);
    await suite((attente) => attente.accepter());
    expect(etats()[1]).toEqual(["coupee.pdf", "complete", 500]);
    // Retirer une pièce reprise du serveur ne demande aucun transfert en cours.
    await pieces.retirer("p1");
    flush();
    expect(retirer.mock.calls).toEqual([[BROUILLON, "p1"]]);
    expect(pieces.liste().map((piece) => piece.id)).not.toContain("p1");
    fin();
  });

  it("arrête tous les transferts à la fermeture", async () => {
    const { envoyer, pieces, etats, fin } = banc();
    pieces.joindre([fichier("un.pdf", 10), fichier("deux.pdf", 10)]);
    await tourner();
    pieces.arreter();
    await tourner();
    expect(etats()).toEqual([
      ["un.pdf", "annulee", 0],
      ["deux.pdf", "annulee", 0],
    ]);
    expect(envoyer.mock.calls.map((appel) => appel[4]?.aborted)).toEqual([
      true,
      true,
    ]);
    fin();
  });
});
