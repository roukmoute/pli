import { afterEach, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import {
  creerDossier,
  importerFichier,
  joindreCopie,
  lireDossier,
  lireFichier,
  manque,
  modifierEntree,
  supprimerEntree,
} from "./mes-fichiers";

const CONTENU = {
  dossier: null,
  chemin: [],
  entrees: [],
  espace: { utilise: 0, quota: 10 },
};

function serveur(reponse: () => Response = () => Response.json(CONTENU)) {
  const appels: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      appels.push({ url, init });
      return reponse();
    }),
  );
  return appels;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it("lit la racine ou un dossier, et refuse une réponse inattendue", async () => {
  const appels = serveur();
  expect(await lireDossier()).toEqual(CONTENU);
  await lireDossier("a b/c");
  expect(appels.map((a) => a.url)).toEqual([
    "/api/v1/files",
    "/api/v1/files?dossier=a%20b%2Fc",
  ]);
  for (const corps of [
    null,
    { ...CONTENU, chemin: null },
    { ...CONTENU, entrees: {} },
    { ...CONTENU, espace: { utilise: "0", quota: 10 } },
    { ...CONTENU, espace: { utilise: 0 } },
    { chemin: [], entrees: [] },
  ]) {
    serveur(() => Response.json(corps));
    await expect(lireDossier()).rejects.toThrow(
      "Réponse de « Mes fichiers » inattendue.",
    );
  }
});

it("importe un fichier en flux, sous son nom encodé et son type", async () => {
  const appels = serveur(() => Response.json({ id: "f", nom: "été.txt" }));
  const fichier = new Blob(["abc"], { type: "text/plain" });
  expect(await importerFichier(fichier, "été.txt", "d1")).toEqual({
    id: "f",
    nom: "été.txt",
  });
  const [{ url, init }] = appels;
  expect(url).toBe("/api/v1/files?dossier=d1");
  expect(init.method).toBe("POST");
  expect(init.body).toBe(fichier);
  const entetes = new Headers(init.headers);
  expect(entetes.get("X-Pli-Nom")).toBe("%C3%A9t%C3%A9.txt");
  expect(entetes.get("Content-Type")).toBe("text/plain");
  await importerFichier(new Blob(["x"]), "sans type");
  const sansType = new Headers(appels[1].init.headers);
  expect(appels[1].url).toBe("/api/v1/files");
  expect(sansType.get("Content-Type")).toBe("application/octet-stream");
});

it("crée, renomme, déplace, supprime et lit les entrées", async () => {
  const appels = serveur(() => Response.json({ id: "e" }));
  await creerDossier("Factures");
  await creerDossier("2025", "d1");
  const entree = {
    id: "e/1",
    genre: "fichier",
    nom: "a",
    version: 3,
    taille: 1,
    modifie: 0,
  } as const;
  await modifierEntree(entree, { nom: "b" });
  await modifierEntree(entree, { dossier: null });
  expect(appels.map(({ url, init }) => [url, init.method, init.body])).toEqual([
    ["/api/v1/files/folders", "POST", '{"nom":"Factures","dossier":null}'],
    ["/api/v1/files/folders", "POST", '{"nom":"2025","dossier":"d1"}'],
    ["/api/v1/files/e%2F1", "PATCH", '{"nom":"b","version":3}'],
    ["/api/v1/files/e%2F1", "PATCH", '{"dossier":null,"version":3}'],
  ]);
  serveur(() => new Response(null, { status: 204 }));
  await supprimerEntree("e/1");
  const lecture = serveur(() => new Response("octets"));
  expect(await (await lireFichier("e/1")).text()).toBe("octets");
  expect(lecture[0].url).toBe("/api/v1/files/e%2F1/content");
});

it("joint une copie figée au brouillon", async () => {
  const appels = serveur(() => Response.json({ id: "p", etat: "complete" }));
  expect(await joindreCopie("b/1", "p", "f")).toEqual({
    id: "p",
    etat: "complete",
  });
  expect(appels[0].url).toBe("/api/v1/drafts/b%2F1/attachments/copy");
  expect(appels[0].init.body).toBe('{"piece":"p","fichier":"f"}');
});

it("lit l’espace qui manque dans un refus de quota, et seulement là", () => {
  const plein = new ApiError(507, "quota_depasse", "Plein.", {
    necessaire: 5,
    libre: 2,
  });
  expect(manque(plein)).toEqual({ necessaire: 5, libre: 2 });
  expect(manque(new ApiError(413, "piece_trop_grosse", "Gros.", {}))).toBe(
    undefined,
  );
  // Seul un refus de quota dit l’espace qui manque, même si un autre porte ces nombres.
  expect(
    manque(new ApiError(409, "nom_pris", "Pris.", { necessaire: 5, libre: 2 })),
  ).toBe(undefined);
  expect(manque(new ApiError(507, "quota_depasse", "Plein.", null))).toBe(
    undefined,
  );
  expect(
    manque(
      new ApiError(507, "quota_depasse", "Plein.", {
        necessaire: "5",
        libre: 2,
      }),
    ),
  ).toBe(undefined);
  expect(
    manque(new ApiError(507, "quota_depasse", "Plein.", { necessaire: 5 })),
  ).toBe(undefined);
  expect(manque(new Error("réseau"))).toBe(undefined);
});
