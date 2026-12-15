import { flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import {
  creerKdrive,
  delierKdrive,
  joindreDepuisKdrive,
  lierKdrive,
  lireKdrive,
  parcourirKdrive,
} from "./kdrive";

afterEach(() => {
  vi.unstubAllGlobals();
});

const liaison = {
  drive: 777,
  nom: "kDrive de la recette",
  lie_a: 1_800_000_000,
  etat: "pret" as const,
};
const page = {
  elements: [
    {
      id: 2,
      nom: "Documents",
      dossier: true,
      taille: null,
      media: null,
      signale: false,
    },
    {
      id: 4,
      nom: "notes.txt",
      dossier: false,
      taille: 16,
      media: "text/plain",
      signale: false,
    },
  ],
  suite: "p2",
};

function serveur(reponse: () => Response) {
  const appels: [string, string | undefined, unknown][] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      appels.push([url, init.method, init.body]);
      return reponse();
    }),
  );
  return appels;
}

it("lit, lie, parcourt et délie le kDrive de la boîte", async () => {
  let corps: unknown = { active: true, liaison };
  const appels = serveur(() => Response.json(corps));
  expect(await lireKdrive()).toEqual({ active: true, liaison });
  expect(await lierKdrive("jeton", 777)).toEqual({ active: true, liaison });
  corps = page;
  expect(await parcourirKdrive(2, "p 2")).toEqual(page);
  expect(await parcourirKdrive(1)).toEqual(page);
  corps = { active: true, liaison: null };
  expect(await delierKdrive()).toEqual(corps);
  corps = { id: "p", nom: "notes.txt" };
  await joindreDepuisKdrive("b/1", "p", 4);
  expect(appels).toEqual([
    ["/api/v1/kdrive", "GET", undefined],
    [
      "/api/v1/kdrive",
      "PUT",
      JSON.stringify({ token: "jeton", drive_id: 777 }),
    ],
    ["/api/v1/kdrive/files?dossier=2&curseur=p+2", "GET", undefined],
    ["/api/v1/kdrive/files?dossier=1", "GET", undefined],
    ["/api/v1/kdrive", "DELETE", undefined],
    [
      "/api/v1/drafts/b%2F1/attachments/kdrive",
      "POST",
      JSON.stringify({ piece: "p", fichier: 4 }),
    ],
  ]);
});

it("refuse une réponse de forme inattendue", async () => {
  for (const corps of [
    null,
    { active: "oui", liaison: null },
    { active: true },
    { active: true, liaison: { ...liaison, etat: "autre" } },
    { active: true, liaison: { ...liaison, drive: "777" } },
    { active: true, liaison: { ...liaison, nom: 1 } },
    { active: true, liaison: { ...liaison, lie_a: null } },
    { active: true, liaison: "lié" },
  ]) {
    serveur(() => Response.json(corps));
    await expect(lireKdrive()).rejects.toThrow("Réponse kDrive inattendue.");
  }
  const element = page.elements[1];
  for (const corps of [
    null,
    "page",
    { elements: {}, suite: null },
    { elements: [], suite: 2 },
    { elements: [] },
    { elements: [null], suite: null },
    { elements: [{ ...element, id: "4" }], suite: null },
    { elements: [{ ...element, nom: null }], suite: null },
    { elements: [{ ...element, dossier: 0 }], suite: null },
    { elements: [{ ...element, signale: "non" }], suite: null },
    { elements: [{ ...element, taille: "16" }], suite: null },
    { elements: [{ ...element, media: 1 }], suite: null },
  ]) {
    serveur(() => Response.json(corps));
    await expect(parcourirKdrive(1)).rejects.toThrow(
      "Réponse kDrive inattendue.",
    );
  }
});

it("tient l’état de kDrive à jour après la lecture, la liaison et la déliaison", async () => {
  const lie = { active: true, liaison };
  const acces = {
    lire: vi.fn(async () => ({ active: true, liaison: null })),
    lier: vi.fn(async () => lie),
    delier: vi.fn(async () => ({ active: true, liaison: null })),
    parcourir: vi.fn(),
  };
  const kdrive = creerKdrive(acces);
  expect(kdrive.etat()).toBeUndefined();
  expect(kdrive.acces).toBe(acces);
  await kdrive.charger();
  flush();
  expect(kdrive.etat()).toEqual({ active: true, liaison: null });
  await kdrive.lier("jeton", 777);
  flush();
  expect(acces.lier).toHaveBeenCalledWith("jeton", 777);
  expect(kdrive.etat()).toEqual(lie);
  await kdrive.delier();
  flush();
  expect(kdrive.etat()?.liaison).toBeNull();
  // Un refus laisse l’état tel qu’il était, et se rend à l’appelant.
  acces.lier.mockRejectedValueOnce(new Error("refus"));
  await expect(kdrive.lier("x", 1)).rejects.toThrow("refus");
  flush();
  expect(kdrive.etat()?.liaison).toBeNull();
});
