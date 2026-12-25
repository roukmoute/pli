import { expect, it, vi } from "vitest";
import { fil, page } from "../../tests/fils";
import {
  appliquerChangements,
  type Changements,
  ecouterCompte,
  lireChangements,
} from "./evenements";
import { creerRattrapage } from "./rattrapage";

const initiale = {
  ...page(
    [fil("vieux", 20), fil("passé", 30), fil("lu", 40, false)],
    "curseur",
    7,
  ),
  compte: 3,
};
const lot: Changements = {
  compte: 3,
  depuis: 7,
  revision: 10,
  revision_tri: 1,
  compteurs: { reception: 13, flux: 2, justificatifs: 0 },
  expediteurs_en_attente: 4,
  totaux: { reception: 13 },
  vues: {
    reception: {
      modifies: [fil("passé", 35, false), fil("neuf", 77), fil("loin", 10)],
      retires: ["vieux"],
    },
  },
};

it("fusionne les fils par identifiant dans la fenêtre déjà chargée et remplace les compteurs", () => {
  const actualisee = appliquerChangements(initiale, "reception", lot);
  expect(actualisee.nouveaux.map((f) => f.id)).toEqual(["neuf"]);
  expect(actualisee.deja_vus.map((f) => f.id)).toEqual(["lu", "passé"]);
  expect(actualisee).toMatchObject({
    total: 13,
    expediteurs_en_attente: 4,
    revision: 10,
    curseur_suivant: "curseur",
  });
  expect(appliquerChangements(actualisee, "reception", lot)).toBe(actualisee);
  expect(
    appliquerChangements(initiale, "reception", { ...lot, depuis: 8 }),
  ).toBe(initiale);
  expect(
    appliquerChangements(initiale, "reception", { ...lot, compte: 4 }),
  ).toBe(initiale);
  expect(
    appliquerChangements(
      { ...initiale, curseur_suivant: null },
      "reception",
      lot,
    ).nouveaux.map((f) => f.id),
  ).toContain("loin");
  expect(appliquerChangements(initiale, "favoris", lot)).toMatchObject({
    total: 0,
    expediteurs_en_attente: 4,
  });
});

it("actualise les deux compteurs de piles dans la réception", () => {
  const avecPiles = {
    ...lot,
    totaux: { ...lot.totaux, repondre_plus_tard: 2, de_cote: 1 },
  };
  expect(appliquerChangements(initiale, "reception", avecPiles).piles).toEqual({
    repondre_plus_tard: 2,
    de_cote: 1,
  });
  expect(appliquerChangements(initiale, "reception", lot).piles).toEqual({
    repondre_plus_tard: 0,
    de_cote: 0,
  });
  expect(
    appliquerChangements(initiale, "flux", avecPiles).piles,
  ).toBeUndefined();
});

it("garde les fils déjà affichés et n’insère que les nouveautés devant la borne", () => {
  const avant = {
    ...page([fil("tête", 50), fil("haut", 40), fil("borne", 30)], "suite", 7),
    compte: 3,
  };
  const delta = {
    ...lot,
    vues: {
      reception: {
        retires: [],
        modifies: [
          fil("milieu", 35),
          fil("haut", 10),
          fil("zèbre", 30),
          fil("aile", 30),
          fil("ancien", 29),
        ],
      },
    },
  };
  expect(
    appliquerChangements(avant, "reception", delta).nouveaux.map((f) => f.id),
  ).toEqual(["tête", "milieu", "zèbre", "borne", "haut"]);
  expect(
    appliquerChangements({ ...avant, nouveaux: [] }, "reception", delta)
      .nouveaux,
  ).toHaveLength(5);
});

it("contrôle le compte et les révisions de la réponse", async () => {
  let reponse = lot;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(reponse)),
  );
  expect(await lireChangements(3, 7)).toEqual(lot);
  reponse = { ...lot, revision: 7 };
  expect(await lireChangements(3, 7)).toEqual(reponse);
  for (const invalide of [
    { ...lot, compte: 4 },
    { ...lot, depuis: 8 },
    { ...lot, revision: 6 },
    { ...lot, revision: 7.5 },
  ]) {
    reponse = invalide;
    await expect(lireChangements(3, 7)).rejects.toThrow("incohérente");
  }
});

it("le titulaire du verrou distribue exclusivement les révisions du compte et le libère à la fermeture", async () => {
  const signaux: EventTarget[] = [];
  const fermer = vi.fn(),
    envoyer = vi.fn(),
    fermerCanal = vi.fn();
  const canal = {
    onmessage: undefined as ((e: MessageEvent) => void) | undefined,
    postMessage: envoyer,
    close: fermerCanal,
  };
  vi.stubGlobal(
    "BroadcastChannel",
    new Proxy(Object, { construct: () => canal }),
  );
  vi.stubGlobal(
    "EventSource",
    new Proxy(Object, {
      construct: () => {
        const source = Object.assign(new EventTarget(), { close: fermer });
        signaux.push(source);
        return source;
      },
    }),
  );
  const demande = vi.fn(
    async (_nom: string, _options: unknown, action: () => Promise<void>) =>
      action(),
  );
  const ancien = Object.getOwnPropertyDescriptor(navigator, "locks");
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: { request: demande },
  });
  try {
    const actualiser = vi.fn();
    const clore = ecouterCompte(3, actualiser);
    for (const data of [
      "incorrect",
      null,
      {},
      { compte: 2, revision: 10 },
      { compte: 3, revision: -1 },
      { compte: 3, revision: 1.1 },
      { compte: 3, revision: 0 },
      { compte: 3, revision: 10 },
    ]) {
      signaux[0].dispatchEvent(
        new MessageEvent("revision", {
          data: typeof data === "string" ? data : JSON.stringify(data),
        }),
      );
    }
    expect(actualiser.mock.calls).toEqual([[0], [10]]);
    expect(envoyer).toHaveBeenCalledWith({ compte: 3, revision: 10 });
    canal.onmessage?.(
      new MessageEvent("message", { data: { compte: 4, revision: 45 } }),
    );
    canal.onmessage?.(
      new MessageEvent("message", { data: { compte: 3, revision: 12 } }),
    );
    expect(actualiser.mock.calls).toEqual([[0], [10], [12]]);
    clore();
    await vi.waitFor(() => expect(fermer).toHaveBeenCalledTimes(1));
    expect(fermerCanal).toHaveBeenCalledTimes(1);
  } finally {
    if (ancien) Object.defineProperty(navigator, "locks", ancien);
    else Reflect.deleteProperty(navigator, "locks");
  }
});

it("applique les arrivées aux vues ouvertes et recharge le tri quand son contenu change", async () => {
  const { creerCourrier } = await import("./vues");
  const { flush } = await import("solid-js");
  const courrier = creerCourrier(3);
  const reception = courrier.obtenirVue("reception");
  const flux = courrier.obtenirVue("flux");
  const favoris = courrier.obtenirVue("favoris");
  const inconnue = courrier.obtenirVue("dossier/703");
  const modifierFavoris = vi.spyOn(favoris.source, "corriger");
  const modifierInconnue = vi.spyOn(inconnue.source, "corriger");
  vi.useFakeTimers();
  vi.stubGlobal("EventSource", vi.fn());
  vi.stubGlobal("BroadcastChannel", undefined);
  const fetch = vi.fn(async (path: string) => {
    if (path.includes("/views/reception"))
      return Response.json({
        ...initiale,
        vue: "reception",
        curseur_suivant: null,
      });
    if (path.includes("/views/favoris"))
      return Response.json({
        ...initiale,
        vue: "favoris",
        revision: lot.revision,
        curseur_suivant: null,
      });
    if (path.includes("/views/flux"))
      return Response.json({ ...initiale, vue: "flux", curseur_suivant: null });
    if (path.includes("/changes?depuis=7"))
      return Response.json({
        ...lot,
        vues: { ...lot.vues, tri: { modifies: [], retires: [] } },
      });
    if (path.includes("/screener/"))
      return Response.json({
        compte: 3,
        revision: 7,
        expediteurs: [],
        suite: null,
      });
    throw Error(path);
  });
  vi.stubGlobal("fetch", fetch);
  try {
    await Promise.all([flux.charger(), favoris.charger()]);
    const fermer = courrier.direct();
    await vi.advanceTimersByTimeAsync(5000);
    await vi.waitFor(() =>
      expect(reception.source.valeur()?.revision).toBe(10),
    );
    flush();
    expect(flux.source.valeur()?.revision).toBe(10);
    expect(modifierFavoris).not.toHaveBeenCalled();
    expect(modifierInconnue).not.toHaveBeenCalled();
    expect(reception.source.valeur()?.compteurs).toEqual(lot.compteurs);
    fermer();
    expect(
      fetch.mock.calls.some(([p]) => p.includes("/changes?depuis=7")),
    ).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it("relit la première page après l’import sans verser toute la boîte dans la fenêtre", async () => {
  const { creerCourrier } = await import("./vues");
  const courrier = creerCourrier(3);
  const reception = courrier.obtenirVue("reception");
  const attente = {
    ...initiale,
    nouveaux: [],
    deja_vus: [],
    curseur_suivant: null,
    couverture: { import_en_cours: true, proportion_indexee: null },
  };
  reception.source.corriger((p) => p, attente);
  const frais = {
    ...initiale,
    revision: 10,
    vue: "reception",
    curseur_suivant: "prochaine",
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.includes("/changes?depuis=7")) return Response.json(lot);
      if (url.endsWith("/views/reception")) return Response.json(frais);
      throw Error(url);
    }),
  );
  vi.stubGlobal("EventSource", vi.fn());
  vi.stubGlobal("BroadcastChannel", undefined);
  vi.useFakeTimers();
  const fermer = courrier.direct();
  try {
    await vi.advanceTimersByTimeAsync(5000);
    await vi.waitFor(() =>
      expect(reception.source.valeur()?.curseur_suivant).toBe("prochaine"),
    );
    expect(reception.source.valeur()?.nouveaux).toEqual(frais.nouveaux);
  } finally {
    fermer();
    vi.useRealTimers();
  }
});

it("abandonne les changements qui arrivent après la fermeture de la boîte", async () => {
  const { creerCourrier } = await import("./vues");
  const { reponseRetenue } = await import("../../tests/reponse-retenue");
  const courrier = creerCourrier(3);
  const reception = courrier.obtenirVue("reception");
  const retard = reponseRetenue();
  vi.stubGlobal("EventSource", vi.fn());
  vi.stubGlobal("BroadcastChannel", undefined);
  const fetch = vi.fn(async (p: string) =>
    p.includes("/changes?")
      ? retard.promise
      : Response.json({ ...initiale, vue: "reception", curseur_suivant: null }),
  );
  vi.stubGlobal("fetch", fetch);
  await reception.charger();
  vi.useFakeTimers();
  try {
    const fermer = courrier.direct();
    await vi.advanceTimersByTimeAsync(5000);
    await vi.advanceTimersByTimeAsync(5000);
    expect(
      fetch.mock.calls.filter(([p]) => p.includes("/changes?")),
    ).toHaveLength(1);
    fermer();
    retard.resolve(Response.json(lot));
    await vi.advanceTimersByTimeAsync(1);
    expect(reception.source.valeur()?.revision).toBe(7);
  } finally {
    vi.useRealTimers();
  }
});

it.each([true, false])(
  "cesse aussi le sondage de repli quand le verrou est disponible %s",
  (sansCanal) => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal("EventSource", vi.fn());
      vi.stubGlobal("BroadcastChannel", sansCanal ? undefined : vi.fn());
      vi.stubGlobal("navigator", {
        locks: sansCanal ? { request: vi.fn() } : undefined,
      });
      const relever = vi.fn();
      const arreter = ecouterCompte(3, relever);
      vi.advanceTimersByTime(5000);
      expect(relever).toHaveBeenCalledTimes(1);
      arreter();
      vi.advanceTimersByTime(5000);
      expect(relever).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  },
);

it("pannes : une révision annoncée deux fois puis une révision manquée ne perdent ni ne doublent un changement", async () => {
  const sources: EventTarget[] = [];
  vi.stubGlobal(
    "BroadcastChannel",
    new Proxy(Object, {
      construct: () => ({ postMessage: vi.fn(), close: vi.fn() }),
    }),
  );
  vi.stubGlobal(
    "EventSource",
    new Proxy(Object, {
      construct: () => {
        const source = Object.assign(new EventTarget(), { close: vi.fn() });
        sources.push(source);
        return source;
      },
    }),
  );
  vi.stubGlobal("navigator", {
    locks: {
      request: async (_: string, __: unknown, action: () => Promise<void>) =>
        action(),
    },
  });
  const suite = (depuis: number, revision: number): Changements => ({
    ...lot,
    depuis,
    revision,
  });
  const compte = {
    depart: vi.fn(async () => 9),
    changements: vi.fn(async (depuis: number) =>
      suite(depuis, depuis === 9 ? 10 : 12),
    ),
    appliquer: vi.fn(),
    instantane: vi.fn(async () => 0),
    confirmer: vi.fn(),
    horsLigne: vi.fn(),
  };
  const rattrapage = creerRattrapage(compte);
  const clore = ecouterCompte(3, (revision) => {
    void rattrapage.recevoir(revision);
  });
  const annoncer = (revision: number) =>
    sources[0].dispatchEvent(
      new MessageEvent("revision", {
        data: JSON.stringify({ compte: 3, revision }),
      }),
    );
  try {
    annoncer(10);
    annoncer(10);
    await vi.waitFor(() => expect(compte.confirmer.mock.calls).toEqual([[10]]));
    // La révision 11 ne vient jamais : la 12 relit tout ce qui suit la 10.
    annoncer(12);
    await vi.waitFor(() =>
      expect(compte.confirmer.mock.calls).toEqual([[10], [12]]),
    );
    expect(compte.changements.mock.calls).toEqual([[9], [10]]);
    expect(compte.appliquer.mock.calls).toEqual([
      [suite(9, 10)],
      [suite(10, 12)],
    ]);
  } finally {
    clore();
    rattrapage.fermer();
    vi.unstubAllGlobals();
  }
});

it("remplace les cartes de Réception et les retire au dernier retrait", () => {
  const reponses = { total: 1, fils: [{ ...fil("vieux", 20), compte: 3 }] };
  const entree = appliquerChangements(initiale, "reception", {
    ...lot,
    reponses,
  });
  expect(entree.reponses).toEqual(reponses);
  expect(
    appliquerChangements(initiale, "flux", { ...lot, reponses }).reponses,
  ).toBeUndefined();
  expect(
    appliquerChangements(entree, "reception", { ...lot, revision: 11 })
      .reponses,
  ).toBeUndefined();
});
