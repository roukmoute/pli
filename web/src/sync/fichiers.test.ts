import { describe, expect, it, vi } from "vitest";
import {
  ecrireDemande,
  lireDemande,
  lireGalerie,
  type PieceGalerie,
  servirPiece,
} from "./fichiers";

const recu: PieceGalerie = {
  message: "1-1-5",
  fil: "1/id/recu",
  partie: "2",
  nom: "recu.pdf",
  mime: "application/pdf",
  type: "pdf",
  taille: 1234,
  date: 1735689600,
  expediteur: { nom: "Caisse", adresse: "caisse@recette.test" },
};

describe("demande de galerie", () => {
  it("lit les filtres de l’adresse et ignore une valeur inconnue", () => {
    expect(
      lireDemande("?type=pdf&expediteur=%20Caisse@Recette.test%20&tri=nom"),
    ).toEqual({ type: "pdf", expediteur: "caisse@recette.test", tri: "nom" });
    expect(lireDemande("?type=inconnu&tri=poids&expediteur=%20")).toEqual({
      tri: "date",
    });
    expect(lireDemande("")).toEqual({ tri: "date" });
  });

  it("écrit seulement les filtres choisis, le tri par défaut omis", () => {
    expect(ecrireDemande({ tri: "date" })).toBe("");
    expect(
      ecrireDemande(
        { type: "pdf", expediteur: "caisse@recette.test", tri: "taille" },
        "c1",
      ),
    ).toBe("?type=pdf&expediteur=caisse%40recette.test&tri=taille&curseur=c1");
    expect(ecrireDemande({ tri: "nom" })).toBe("?tri=nom");
  });
});

describe("lireGalerie", () => {
  function repondre(corps: unknown) {
    const appels: { url: URL; init?: RequestInit }[] = [];
    vi.stubGlobal("fetch", async (adresse: string, init?: RequestInit) => {
      appels.push({ url: new URL(adresse, "http://pli.test"), init });
      return Response.json(corps);
    });
    return appels;
  }
  const page = {
    type: "pdf",
    expediteur: "caisse@recette.test",
    tri: "nom",
    pieces: [recu],
    expediteurs: [],
    curseur_suivant: null,
  };
  const demande = {
    type: "pdf",
    expediteur: "caisse@recette.test",
    tri: "nom",
  } as const;

  it("demande une page de la galerie et la rend si elle répond à la demande", async () => {
    const appels = repondre(page);
    const signal = new AbortController().signal;
    expect(await lireGalerie(demande, "c1", signal)).toEqual(page);
    expect(appels[0].url.pathname).toBe("/api/v1/files/attachments");
    expect(appels[0].url.search).toBe(
      "?type=pdf&expediteur=caisse%40recette.test&tri=nom&curseur=c1",
    );
    expect(appels[0].init?.signal).toBe(signal);
    repondre({ ...page, type: null, expediteur: null, tri: "date" });
    expect((await lireGalerie({ tri: "date" })).pieces).toEqual([recu]);
  });

  it("refuse une page qui répond à une autre demande", async () => {
    for (const corps of [
      { ...page, tri: "date" },
      { ...page, type: "image" },
      { ...page, type: null },
      { ...page, expediteur: "noa@recette.test" },
      { ...page, pieces: {} },
      { ...page, expediteurs: null },
      null,
    ]) {
      repondre(corps);
      await expect(lireGalerie(demande)).rejects.toThrow(
        "Réponse de galerie inattendue.",
      );
    }
  });
});

describe("servirPiece", () => {
  it("trouve la pièce dans sa lettre ouverte par le serveur", async () => {
    const appels: string[] = [];
    vi.stubGlobal("fetch", async (adresse: string) => {
      appels.push(adresse);
      return Response.json({
        etat: "disponible",
        contenu: {
          html: "",
          pieces: [
            { partie: "3", servi: "image/png", nom: "timbre.png" },
            { partie: "2", servi: "application/pdf", nom: "recu.pdf" },
          ],
        },
      });
    });
    expect(await servirPiece(recu)).toEqual({
      partie: "2",
      servi: "application/pdf",
    });
    expect(appels).toEqual(["/api/v1/messages/1-1-5"]);
  });

  it("échoue quand la lettre ne sert pas cette pièce", async () => {
    for (const corps of [
      { contenu: { pieces: [{ partie: "3", servi: "image/png" }] } },
      { contenu: { pieces: [{ partie: "2" }] } },
      { contenu: {} },
      {},
      null,
    ]) {
      vi.stubGlobal("fetch", async () => Response.json(corps));
      await expect(servirPiece(recu)).rejects.toThrow(
        "Pièce absente de sa lettre.",
      );
    }
  });
});
