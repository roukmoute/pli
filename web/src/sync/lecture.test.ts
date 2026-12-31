import { createSignal } from "solid-js";
import { expect, it, vi } from "vitest";
import reception from "../../tests/reception-vide.json";
import { reponseRetenue } from "../../tests/reponse-retenue";
import { documentMessage } from "../courrier/document-message";
import {
  appliquerLecture,
  boiteDuFil,
  creerLectures,
  imageIntegree,
} from "./lecture";
import { rangFil } from "./projection-tri";
import { ressource } from "./ressource";
import { creerCourrier, type Fil } from "./vues";

it("résout uniquement les références connues du message et garde les sources distantes sous contrôle", () => {
  const html = [
    '<img src="inconnu">',
    '<img src="cid:pli-9">',
    '<img src="cid:pli-0">',
    '<img src="cid:pli-1">',
    '<img src="cid:pli-2">',
    '<img src="cid:pli-3">',
    '<img alt="vide">',
  ].join("");
  const contenu = {
    html,
    pieces: [],
    images: [
      { type: "integree", partie: 4 },
      { type: "distante", url: "https://exemple.test/photo" },
      { type: "distante", url: "ftp://exemple.test/fichier" },
      { type: "integree", partie: 8 },
    ],
  } as const;
  const copie = { ...contenu, pieces: [], images: [...contenu.images] };
  const images = new Map([[4, "data:image/png;base64,QQ=="]]);
  function sources(accord: boolean) {
    const document = new DOMParser().parseFromString(
      documentMessage(
        copie,
        accord && new Map([[1, "data:image/png;base64,BAUG"]]),
        images,
      ).srcdoc,
      "text/html",
    );
    return [...document.images].map((i) => i.getAttribute("src"));
  }
  expect(sources(false)).toEqual([null, null, images.get(4), null, null, null]);
  expect(sources(true)).toEqual([
    null,
    null,
    images.get(4),
    "data:image/png;base64,BAUG",
    null,
    null,
  ]);
});

function ligne(id: string, non_lu: boolean, date: number): Fil {
  return {
    id,
    non_lu,
    date,
    objet: id,
    expediteur: { nom: null, adresse: null },
    extrait: "",
    nombre_messages: 1,
    etoile: false,
    repondu: false,
    transfere: false,
    piece_jointe: false,
  };
}
it("répartit les fils avec la révision de chaque vue et respecte les opérations concurrentes", async () => {
  const base = {
    ...reception,
    nouveaux: [ligne("a", true, 9), ligne("b", true, 3)],
    deja_vus: [ligne("c", false, 8)],
  };
  const lecture = {
    fil: "a",
    revision: base.revision,
    non_lus: { reception: false },
  };
  expect(appliquerLecture(base, "flux", lecture)).toBe(base);
  expect(
    appliquerLecture(base, "reception", {
      ...lecture,
      revision: base.revision - 1,
    }),
  ).toBe(base);
  const lu = appliquerLecture(base, "reception", lecture);
  expect(lu.nouveaux.map((f) => f.id)).toEqual(["b"]);
  expect(lu.deja_vus.map((f) => [f.id, f.non_lu])).toEqual([
    ["a", false],
    ["c", false],
  ]);
  const attente = reponseRetenue();
  const fetch = vi.fn(async (url: string) => {
    if (url.endsWith("/views/reception")) return Response.json(base);
    if (url.endsWith("/threads/a"))
      return Response.json([
        { id: "1", non_lu: true },
        { id: "2", non_lu: true },
      ]);
    if (url.endsWith("/messages/1/open")) return attente.promise;
    if (url.endsWith("/messages/2/open"))
      return Response.json({ ...lecture, revision: 6 });
    throw Error(url);
  });
  vi.stubGlobal("fetch", fetch);
  const courrier = creerCourrier(3);
  const fils = courrier.lectures.fil("a");
  const receptionCache = courrier.obtenirVue("reception");
  courrier.obtenirVue("flux");
  await Promise.all([fils.charger(), receptionCache.charger()]);
  const premiere = courrier.lectures.ouvrir("1", "a");
  expect(courrier.lectures.ouvrir("1", "a")).toBe(premiere);
  await courrier.lectures.ouvrir("2", "a");
  expect(fils.etat()).toMatchObject({
    valeur: [
      { id: "1", non_lu: true },
      { id: "2", non_lu: false },
    ],
  });
  attente.resolve(
    Response.json({ ...lecture, revision: 5, non_lus: { reception: true } }),
  );
  await premiere;
  expect(fils.etat()).toMatchObject({
    valeur: [
      { id: "1", non_lu: false },
      { id: "2", non_lu: false },
    ],
  });
  expect(receptionCache.etat()).toMatchObject({
    valeur: { deja_vus: [{ id: "a" }, { id: "c" }] },
  });
  expect(fetch.mock.calls).toHaveLength(4);
});

it("applique une seule fois la même révision après une ouverture rejouée", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        fil: "jardin",
        revision: 6,
        non_lus: { reception: false },
      }),
    ),
  );
  const confirmer = vi.fn();
  const cache = creerLectures(confirmer);
  await cache.ouvrir("5", "jardin");
  await cache.ouvrir("5", "jardin");
  expect(confirmer).toHaveBeenCalledTimes(1);
});
it("ne conserve sur disque que le corps disponible dans la limite de taille", async () => {
  const ecrire = vi.fn();
  const lectures = creerLectures(() => {}, {
    espace: "recette",
    espaceCommandes: "operations.recette",
    releverBrouillons: vi.fn(),
    prendre: () => undefined,
    ecrire,
    sature: createSignal(false)[0],
    plein: createSignal(false)[0],
    evince: false,
    toutes: () => [],
    retirer: vi.fn(),
    oublierLectures: vi.fn(),
    autorise: () => true,
    acquitterBrouillon: vi.fn(),
    relireBrouillon: vi.fn(),
  });
  for (const [id, contenu, conserve] of [
    [
      "limite",
      { etat: "disponible", contenu: { html: "x".repeat(262144) } },
      true,
    ],
    [
      "trop-long",
      { etat: "disponible", contenu: { html: "x".repeat(262145) } },
      false,
    ],
    ["absent", { etat: "indisponible" }, false],
  ] as const) {
    ecrire.mockClear();
    vi.stubGlobal("fetch", async () => Response.json(contenu));
    await lectures.corps(id).charger();
    expect(ecrire.mock.calls.length).toBe(conserve ? 1 : 0);
  }
});

function disqueDeTest(ecrire = vi.fn()) {
  return {
    espace: "recette",
    espaceCommandes: "operations.recette",
    releverBrouillons: vi.fn(),
    prendre: () => undefined,
    ecrire,
    sature: createSignal(false)[0],
    plein: createSignal(false)[0],
    evince: false,
    toutes: () => [],
    retirer: vi.fn(),
    oublierLectures: vi.fn(),
    autorise: () => true,
    acquitterBrouillon: vi.fn(),
    relireBrouillon: vi.fn(),
  };
}
const voisine = {
  etat: "disponible",
  version: 2,
  contenu: { html: "<p>Voisine</p>", images: [], pieces: [] },
};
it("précharge un corps sans ouvrir sa lettre et le range dans le cache et sur disque", async () => {
  const ecrire = vi.fn();
  const lectures = creerLectures(() => {}, disqueDeTest(ecrire));
  const reseau = vi.fn(async (_url: string, _options?: RequestInit) =>
    Response.json(voisine),
  );
  vi.stubGlobal("fetch", reseau);
  const controleur = new AbortController();
  await lectures.precharger("1-1-4", controleur.signal);
  expect(reseau).toHaveBeenCalledTimes(1);
  const [url, options] = reseau.mock.calls[0];
  expect([url, options?.method, options?.signal]).toEqual([
    "/api/v1/messages/1-1-4?prechargement=1",
    "GET",
    controleur.signal,
  ]);
  expect(lectures.corps("1-1-4").aJour()).toBe(true);
  expect(lectures.corps("1-1-4").valeur()).toEqual(voisine);
  expect(ecrire).toHaveBeenCalledWith("corps", "1-1-4", voisine);
  // Déjà à jour, le corps ne repart pas.
  await lectures.precharger("1-1-4", controleur.signal);
  expect(reseau).toHaveBeenCalledTimes(1);
});
it("laisse un courrier trop gros ou indisponible attendre son ouverture", async () => {
  const lectures = creerLectures(() => {});
  vi.stubGlobal("fetch", async () =>
    Response.json({ code: "corps_trop_gros" }, { status: 413 }),
  );
  await expect(
    lectures.precharger("1-1-5", new AbortController().signal),
  ).rejects.toThrow();
  vi.stubGlobal("fetch", async () => Response.json({ etat: "indisponible" }));
  await lectures.precharger("1-1-6", new AbortController().signal);
  for (const id of ["1-1-5", "1-1-6"])
    expect(lectures.corps(id).aJour()).toBe(false);
});
it("ne remplace par un corps reçu à part qu’une copie périmée ou absente", async () => {
  const sauver = vi.fn();
  const copie = ressource(async () => "serveur", undefined, {
    copie: { valeur: "copie", date: 1 },
    sauver,
  });
  expect(copie.aJour()).toBe(false);
  copie.recevoir("prechargee");
  expect([copie.valeur(), copie.aJour()]).toEqual(["prechargee", true]);
  expect(sauver).toHaveBeenCalledWith("prechargee");
  const lue = ressource(async () => "serveur");
  expect(lue.aJour()).toBe(false);
  await lue.charger();
  lue.recevoir("tardive");
  expect(lue.valeur()).toBe("serveur");
});
it("borne chaque cache à quarante entrées et conserve un fil récemment relu", () => {
  const cache = creerLectures(() => {});
  const premiere = cache.fil("0"),
    seconde = cache.fil("1");
  for (let i = 2; i < 40; i++) cache.fil(String(i));
  expect(cache.fil("0")).toBe(premiere);
  cache.fil("40");
  expect(cache.fil("1")).not.toBe(seconde);
  expect(cache.fil("0")).toBe(premiere);
});
it("actualise la ressource déjà affichée après la purge du journal", async () => {
  let objet = "Ancien";
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json([{ id: "lettre", objet }])),
  );
  const cache = creerLectures(() => {});
  const affiche = cache.fil("atelier");
  const quitter = cache.consulter("atelier");
  await vi.waitFor(() => expect(affiche.valeur()?.[0].objet).toBe("Ancien"));
  const corps = cache.corps("lettre");
  corps.corriger((v) => v, {
    etat: "disponible",
    contenu: { html: "Ancien", pieces: [], images: [] },
  });
  objet = "Nouveau";
  cache.invalider();
  expect(affiche.valeur()).toBeUndefined();
  expect(corps.valeur()).toBeUndefined();
  await vi.waitFor(() => expect(affiche.valeur()?.[0].objet).toBe("Nouveau"));
  expect(cache.fil("atelier")).toBe(affiche);
  quitter();
});

it("distingue l’identité du fil ouvert et rejette les types MIME inconnus", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ fil: "autre", revision: 9, non_lus: {} }),
    )
    .mockResolvedValueOnce(
      new Response("pièce", { headers: { "content-type": "text/plain" } }),
    );
  vi.stubGlobal("fetch", fetch);
  const confirmer = vi.fn();
  await expect(creerLectures(confirmer).ouvrir("1", "courant")).rejects.toThrow(
    "Fil",
  );
  expect(confirmer).not.toHaveBeenCalled();
  await expect(imageIntegree("4-5-6", 7)).rejects.toThrow("image");
});

it("garde un fil pendant une panne puis le retire quand le serveur confirme sa disparition", async () => {
  const cache = creerLectures(() => {});
  let statut = 200;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      statut === 200
        ? Response.json([{ id: "lettre", objet: "Courrier en lecture" }])
        : Response.json(
            { code: "indisponible", message: "Indisponible" },
            { status: statut },
          ),
    ),
  );
  const fil = cache.fil("atelier");
  const fermer = cache.consulter("atelier");
  await vi.waitFor(() =>
    expect(fil.valeur()?.[0].objet).toBe("Courrier en lecture"),
  );
  statut = 503;
  await cache.actualiserFils(["atelier"]);
  expect(fil.valeur()?.[0].objet).toBe("Courrier en lecture");
  statut = 404;
  await cache.actualiserFils(["atelier"]);
  expect(fil.valeur()).toEqual([]);
  fermer();
});

it("recharge uniquement le fil encore à l’écran lorsqu’un lot modifie des en-têtes", async () => {
  const fetch = vi.fn(async () => Response.json([]));
  vi.stubGlobal("fetch", fetch);
  const cache = creerLectures(() => {});
  const a = cache.fil("a");
  const b = cache.fil("b");
  const fermerA = cache.consulter("a");
  const fermerB = cache.consulter("b");
  fermerA();
  await cache.actualiserFils(["a", "b", "inconnu"]);
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(cache.fil("a")).not.toBe(a);
  expect(cache.fil("b")).toBe(b);
  await cache.actualiserFils(["a"]);
  expect(fetch).toHaveBeenCalledTimes(3);
  fermerB();
  await cache.actualiserFils(["b"]);
  expect(cache.fil("b")).not.toBe(b);
  expect(fetch).toHaveBeenCalledTimes(3);
});

it("ignore seulement l’écho isolé de sa propre relecture pour les en-têtes", async () => {
  const fetch = vi.fn(async (url: string) =>
    Response.json(
      url.endsWith("/reopen")
        ? { fil: "a", revision: 6, non_lus: { reception: false } }
        : [],
    ),
  );
  vi.stubGlobal("fetch", fetch);
  const cache = creerLectures(() => {});
  const fermer = cache.consulter("a");
  await cache.ouvrir("5", "a", "reopen");
  const entree = cache.fil("a");
  fetch.mockClear();
  await cache.actualiserFils(["a"], { depuis: 5, revision: 6 });
  expect(fetch).not.toHaveBeenCalled();
  await cache.actualiserFils(["a"], { depuis: 4, revision: 6 });
  await cache.actualiserFils(["a"], { depuis: 6, revision: 7 });
  expect(fetch).toHaveBeenCalledTimes(2);
  fermer();
  await cache.actualiserFils(["a"], { depuis: 5, revision: 6 });
  expect(cache.fil("a")).toBe(entree);
});

it("trouve la première boîte de la session qui lit un fil, chaque essai contrôlé par le serveur", async () => {
  const essais: [string, string | null][] = [];
  vi.stubGlobal("fetch", async (url: string, options: RequestInit) => {
    const boite = new Headers(options.headers).get("X-Pli-Compte");
    essais.push([url, boite]);
    if (boite === "2")
      return Response.json(
        { code: "compte_incorrect", message: "Refusé." },
        { status: 403 },
      );
    if (boite === "3")
      return Response.json(
        { code: "courrier_introuvable", message: "Absent." },
        { status: 404 },
      );
    if (boite === "4") return Response.json([]);
    if (boite === "5") return Response.json({ pas: "une liste" });
    return Response.json([{ id: "m-1" }]);
  });
  expect(await boiteDuFil("fil/à part", [2, 3, 4, 5, 6, 7])).toBe(6);
  expect(essais).toEqual(
    [2, 3, 4, 5, 6].map((b) => ["/api/v1/threads/fil%2F%C3%A0%20part", `${b}`]),
  );
  essais.length = 0;
  expect(await boiteDuFil("f", [2, 3])).toBeUndefined();
  expect(essais.map(([, b]) => b)).toEqual(["2", "3"]);
  expect(await boiteDuFil("f", [])).toBeUndefined();
});

it("lit le corps et les en-têtes d’une autre boîte par la requête de celle-ci", async () => {
  const requete = vi.fn(async (chemin: string) =>
    chemin.startsWith("/threads/")
      ? Response.json([])
      : Response.json({
          etat: "disponible",
          version: 1,
          contenu: { html: "<p>Bonjour</p>", images: [], pieces: [] },
        }),
  );
  const lectures = creerLectures(
    vi.fn(),
    undefined,
    undefined,
    requete as unknown as Parameters<typeof creerLectures>[3],
  );
  await lectures.corps("2-1-7").charger();
  await lectures.fil("2/fil").charger();
  expect(requete.mock.calls.map(([chemin]) => chemin)).toEqual([
    "/messages/2-1-7",
    "/threads/2%2Ffil",
  ]);
});

it("respecte une lecture à l’époque Unix et ignore le rang en cache dès le retour en non lu", () => {
  const fil = { date: -1, ouverture: 0 };
  expect(rangFil({ ...fil, non_lu: false })).toBe(0);
  expect(rangFil({ ...fil, non_lu: true })).toBe(-1_000_000);
});

it("classe 40 devant 41 à sa lecture, puis remonte 41 à sa relecture en conservant les dates", () => {
  const page = {
    ...reception,
    nouveaux: [ligne("42", true, 42), ligne("40", true, 40)],
    deja_vus: [ligne("41", false, 41), ligne("39", false, 39)],
  };
  const lire = (fil: string, ouverture: number) => ({
    fil,
    revision: page.revision + 1,
    non_lus: { reception: false },
    ouvertures: { reception: ouverture },
  });
  const a = appliquerLecture(page, "reception", lire("41", 100_000_001));
  const b = appliquerLecture(a, "reception", lire("40", 100_000_002));
  expect(b.deja_vus.map((f) => f.date)).toEqual([40, 41, 39]);
  const c = appliquerLecture(b, "reception", lire("41", 100_000_003));
  expect(c.deja_vus.map((f) => f.date)).toEqual([41, 40, 39]);
  expect(c.nouveaux.map((f) => f.date)).toEqual([42]);
});
