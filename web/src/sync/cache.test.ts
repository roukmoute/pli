import { IDBFactory, IDBKeyRange, IDBObjectStore } from "fake-indexeddb";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Session } from "./session";

const duree = Math.ceil(Date.now() / 1000) + 3600;
function session(utilisateur = 1, compte = 2, tri = 3, fin = duree): Session {
  return {
    address: `test${compte}@recette.test`,
    account_id: compte,
    expires_at: fin,
    contexte: `${utilisateur}.${compte}.${tri}.${fin}`,
  };
}
async function donnees() {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open("pli-courrier");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const rows = await new Promise<unknown[]>((resolve, reject) => {
    const q = db.transaction("lectures").objectStore("lectures").getAll();
    q.onsuccess = () => resolve(q.result);
    q.onerror = () => reject(q.error);
  });
  db.close();
  return rows;
}
beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  localStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "storage");
});
/** Quota que le navigateur annonce pour l’origine. */
function annoncerQuota(quota?: number) {
  Object.defineProperty(navigator, "storage", {
    configurable: true,
    value: { estimate: async () => ({ usage: 0, quota }) },
  });
}
/** Valeur dont la copie sérialisée compte exactement `n` caractères. */
const texte = (n: number) => "x".repeat(n - 2);

it("retrouve les en-têtes du fil lu sur cet appareil avant un nouvel appel réseau", async () => {
  const s = session();
  const { choisirAppareil } = await import("./cache");
  const disque = await choisirAppareil(s, true);
  const { creerLectures } = await import("./lecture");
  const entetes = [
    {
      id: "lettre",
      objet: "Plan de l’atelier",
      nom: null,
      adresse: "atelier@recette.test",
      destinataires: {},
      date: 124,
      non_lu: false,
    },
  ];
  const reseau = vi.fn(async () => Response.json(entetes));
  vi.stubGlobal("fetch", reseau);
  await creerLectures(vi.fn(), disque).fil("atelier").charger();
  expect(reseau).toHaveBeenCalledTimes(1);
  await donnees();

  vi.resetModules();
  // Les modules rechargés repartent de leurs réglages : la coupure reste sans reprise.
  (await import("./api")).reglerReprisesReseau([]);
  const { confirmerAppareil } = await import("./cache");
  const { creerLectures: rouvrir } = await import("./lecture");
  const repris = rouvrir(vi.fn(), await confirmerAppareil(s)).fil("atelier");
  expect(repris.etat()).toMatchObject({
    statut: "pret",
    perime: true,
    valeur: entetes,
  });
  expect(reseau).toHaveBeenCalledTimes(1);

  const enregistrements = await donnees();
  const plusTard = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 1000);
  try {
    reseau.mockRejectedValueOnce(new TypeError("Hors ligne"));
    await repris.charger();
    expect(repris.etat()).toMatchObject({ perime: true, valeur: entetes });
    expect(await donnees()).toEqual(enregistrements);
  } finally {
    plusTard.mockRestore();
  }
});

it("rejette un consentement local illisible et attend une navigation authentifiée", async () => {
  const { APPAREIL, choisirAppareil, confirmerAppareil, reprendreAppareil } =
    await import("./cache");
  const s = session();
  for (const record of [
    "{",
    "null",
    "false",
    "{}",
    '{"appareil":4,"contexte":"1.2.3.4"}',
    '{"appareil":"ancien"}',
  ]) {
    localStorage.setItem(APPAREIL, record);
    expect(await confirmerAppareil(s)).toBeUndefined();
    expect(await reprendreAppareil()).toBeUndefined();
  }
  const cache = await choisirAppareil(s, true);
  expect(cache?.espace).toMatch(/^1\.2\.3\./);
  cache?.ecrire("corps", "conserve", "Lettre");
  for (const performance of [
    {},
    { getEntriesByType: () => [] },
    { getEntriesByType: () => [{}] },
    { getEntriesByType: () => [{ serverTiming: [{ name: "autre" }] }] },
    {
      getEntriesByType: () => [
        { serverTiming: [{ name: "pli", description: session(42).contexte }] },
      ],
    },
  ]) {
    vi.stubGlobal("performance", performance);
    expect(await reprendreAppareil()).toBeUndefined();
    expect(cache?.prendre("corps", "conserve")?.valeur).toBe("Lettre");
  }
});

it("cesse de servir une copie exactement à l’expiration de la session", async () => {
  const { choisirAppareil } = await import("./cache");
  const fin = Math.floor(Date.now() / 1000) + 10;
  const horloge = vi.spyOn(Date, "now").mockReturnValue(fin * 1000 - 1);
  try {
    const cache = await choisirAppareil(session(1, 2, 3, fin), true);
    cache?.ecrire("fil", "a", "A");
    expect(cache?.prendre("fil", "a")?.valeur).toBe("A");
    horloge.mockReturnValue(fin * 1000);
    expect(cache?.prendre("fil", "a")).toBeUndefined();
  } finally {
    horloge.mockRestore();
  }
});

it("évince la vue la plus ancienne après réouverture et conserve les autres familles", async () => {
  const { choisirAppareil } = await import("./cache");
  const s = session();
  const cache = await choisirAppareil(s, true);
  const heure = Date.now();
  const horloge = vi.spyOn(Date, "now");
  try {
    for (let n = 0; n < 12; n++) {
      horloge.mockReturnValue(heure + n);
      cache?.ecrire("vue", String(12 - n), n);
    }
    cache?.ecrire("revision", "compte", 4);
    expect(cache?.prendre("vue", "12")?.valeur).toBe(0);
    await donnees();
    vi.resetModules();
    const { confirmerAppareil } = await import("./cache");
    const reprise = await confirmerAppareil(s);
    reprise?.ecrire("vue", "nouvelle", 30);
    expect(reprise?.prendre("vue", "12")).toBeUndefined();
    expect(reprise?.prendre("vue", "1")?.valeur).toBe(11);
    expect(reprise?.prendre("revision", "compte")?.valeur).toBe(4);
    expect(await donnees()).toHaveLength(13);
  } finally {
    horloge.mockRestore();
  }
});

it("prend un dixième du quota annoncé, sans dépasser vingt mégaoctets", async () => {
  const { budgetDuQuota } = await import("./cache");
  expect(budgetDuQuota(1000)).toBe(100);
  expect(budgetDuQuota(100 * 1024 * 1024)).toBe(10 * 1024 * 1024);
  for (const quota of [undefined, 0, 10 ** 12])
    expect(budgetDuQuota(quota)).toBe(20 * 1024 * 1024);
});

it("au-delà du budget, retire les lectures les plus anciennes, puis les listes, jamais les brouillons ni les opérations", async () => {
  annoncerQuota(1000);
  const { choisirAppareil } = await import("./cache");
  const c = await choisirAppareil(session(), true);
  if (!c) throw Error("Appareil de test indisponible");
  const heure = Date.now();
  const horloge = vi.spyOn(Date, "now");
  const ecrire = (minute: number, ...copie: Parameters<typeof c.ecrire>) => {
    horloge.mockReturnValue(heure + minute);
    return c.ecrire(...copie);
  };
  try {
    ecrire(0, "brouillon", "b", texte(300));
    ecrire(0, "operation", "o", texte(300));
    ecrire(1, "vue", "reception", texte(30));
    ecrire(3, "fil", "recent", texte(30));
    // Écrite après le fil, cette lecture reste la plus ancienne par sa date.
    ecrire(2, "corps", "ancien", texte(30));
    expect(c.prendre("corps", "ancien")).toBeDefined();
    ecrire(4, "corps", "nouveau", texte(30));
    expect(c.prendre("corps", "ancien")).toBeUndefined();
    expect(c.prendre("fil", "recent")).toBeDefined();
    ecrire(5, "corps", "gros", texte(70));
    expect(c.prendre("fil", "recent")).toBeUndefined();
    expect(c.prendre("corps", "nouveau")).toBeUndefined();
    // Le volume retombe exactement au budget : la liste reste.
    expect(c.prendre("vue", "reception")?.valeur).toBe(texte(30));
    await ecrire(6, "corps", "enorme", texte(100));
    expect(c.prendre("corps", "gros")).toBeUndefined();
    expect(c.prendre("vue", "reception")).toBeUndefined();
    expect(c.prendre("corps", "enorme")?.valeur).toBe(texte(100));
    expect(c.prendre("brouillon", "b")?.valeur).toBe(texte(300));
    expect(c.prendre("operation", "o")?.valeur).toBe(texte(300));
    const cles = async () =>
      (await donnees()).map((l) => (l as { cle: string }).cle).sort();
    expect(await cles()).toEqual([
      "brouillon/b",
      "corps/enorme",
      "operation/o",
    ]);

    vi.resetModules();
    const { confirmerAppareil } = await import("./cache");
    const reprise = await confirmerAppareil(session());
    await reprise?.ecrire("corps", "suivant", texte(30));
    expect(reprise?.prendre("corps", "enorme")).toBeUndefined();
    expect(await cles()).toEqual([
      "brouillon/b",
      "corps/suivant",
      "operation/o",
    ]);
  } finally {
    horloge.mockRestore();
  }
});

it("une copie que JSON ne sait pas écrire ne pèse rien dans le budget", async () => {
  annoncerQuota(1000);
  const { choisirAppareil } = await import("./cache");
  const c = await choisirAppareil(session(), true);
  if (!c) throw Error("Appareil de test indisponible");
  const boucle: { suite?: unknown } = {};
  boucle.suite = boucle;
  await c.ecrire("corps", "absent", undefined);
  await c.ecrire("corps", "boucle", boucle);
  // Ces deux copies comptent pour zéro : le volume atteint tout juste le budget.
  await c.ecrire("corps", "lettre", texte(100));
  for (const id of ["absent", "boucle", "lettre"])
    expect(c.prendre("corps", id)).toBeDefined();
});

it("un quota plein libère lectures et listes, garde brouillons et opérations, puis retente l’écriture", async () => {
  const { choisirAppareil } = await import("./cache");
  const c = await choisirAppareil(session(), true);
  if (!c) throw Error("Appareil de test indisponible");
  c.ecrire("vue", "reception", "liste");
  // Copie d’un seul caractère, libérée elle aussi en dernier.
  c.ecrire("vue", "compteur", 7);
  c.ecrire("corps", "lu", "lettre");
  c.ecrire("revision", "compte", 4);
  c.ecrire("operation", "op", "à rejouer");
  await c.ecrire("brouillon", "ancien", { revision: "1" });
  const refus = (nom: string) => () => {
    throw new DOMException("Écriture refusée", nom);
  };
  const ecriture = vi.spyOn(IDBObjectStore.prototype, "put");
  try {
    ecriture.mockImplementationOnce(refus("InvalidStateError"));
    expect(await c.ecrire("corps", "autre", "lettre")).toBe(false);
    expect(c.plein()).toBe(false);
    expect(c.prendre("vue", "reception")?.valeur).toBe("liste");

    ecriture.mockImplementationOnce(refus("QuotaExceededError"));
    expect(await c.ecrire("brouillon", "texte", { revision: "2" })).toBe(true);
    expect(c.plein()).toBe(true);
    for (const [groupe, id] of [
      ["vue", "reception"],
      ["vue", "compteur"],
      ["corps", "lu"],
      ["corps", "autre"],
    ] as const)
      expect(c.prendre(groupe, id)).toBeUndefined();
    expect(c.prendre("revision", "compte")?.valeur).toBe(4);
    expect(c.prendre("operation", "op")?.valeur).toBe("à rejouer");
    expect(c.prendre("brouillon", "texte")?.valeur).toEqual({ revision: "2" });
    expect(
      (await donnees()).map((l) => (l as { cle: string }).cle).sort(),
    ).toEqual([
      "brouillon/ancien",
      "brouillon/texte",
      "operation/op",
      "revision/compte",
    ]);

    ecriture
      .mockImplementationOnce(refus("QuotaExceededError"))
      .mockImplementationOnce(refus("QuotaExceededError"));
    expect(await c.ecrire("brouillon", "suite", { revision: "3" })).toBe(false);
    expect(c.prendre("brouillon", "suite")?.valeur).toEqual({ revision: "3" });
  } finally {
    ecriture.mockRestore();
  }
});

it("pannes : reconnaît un stockage évincé par le navigateur entre deux ouvertures et repart d’une base vide", async () => {
  const s = session();
  const { choisirAppareil } = await import("./cache");
  const nouveau = await choisirAppareil(s, true);
  expect(nouveau?.evince).toBe(false);
  await nouveau?.ecrire("vue", "reception", "liste");

  vi.resetModules();
  let { confirmerAppareil } = await import("./cache");
  const ensuite = await confirmerAppareil(s);
  expect(ensuite?.evince).toBe(false);
  expect(ensuite?.prendre("vue", "reception")?.valeur).toBe("liste");

  // L’appareil reste connu de localStorage, mais sa base a disparu.
  vi.resetModules();
  vi.stubGlobal("indexedDB", new IDBFactory());
  ({ confirmerAppareil } = await import("./cache"));
  const reprise = await confirmerAppareil(s);
  expect(reprise?.evince).toBe(true);
  expect(reprise?.prendre("vue", "reception")).toBeUndefined();
  expect(await reprise?.ecrire("vue", "reception", "relue")).toBe(true);
  expect(reprise?.sature()).toBe(false);

  // Après une expiration, la reconnexion du même utilisateur reprend l’appareil.
  const { verrouillerAppareil } = await import("./cache");
  await verrouillerAppareil();
  vi.resetModules();
  vi.stubGlobal("indexedDB", new IDBFactory());
  const { choisirAppareil: reconnecter } = await import("./cache");
  expect((await reconnecter(session(1, 2, 3, duree + 1), true))?.evince).toBe(
    true,
  );
});

it("une reconnexion dans la même page retrouve sa base sans annoncer d’effacement", async () => {
  const { choisirAppareil, verrouillerAppareil } = await import("./cache");
  // La première visite crée la base d’un appareil encore inconnu.
  expect((await choisirAppareil(session(), true))?.evince).toBe(false);
  await verrouillerAppareil();
  const reprise = await choisirAppareil(session(1, 2, 3, duree + 1), true);
  expect(reprise?.autorise()).toBe(true);
  expect(reprise?.evince).toBe(false);
});

it("garde IndexedDB fermé sans consentement, sans session valide ou après expiration", async () => {
  const {
    choisirAppareil,
    confirmerAppareil,
    reprendreAppareil,
    effacerAppareil,
  } = await import("./cache");
  for (const s of [
    session(),
    session(1, 2, 3, 1),
    { ...session(), contexte: "0.3.2.7" },
    { ...session(), contexte: undefined },
  ]) {
    expect(await choisirAppareil(s, false)).toBeUndefined();
    expect(await confirmerAppareil(s)).toBeUndefined();
  }
  expect(await choisirAppareil(session(1, 2, 3, 1), true)).toBeUndefined();
  for (const contexte of [
    `1.2..${duree}`,
    `1.2.3.${duree}.1`,
    `1.7.3.${duree}`,
    "1.2.3.0",
  ]) {
    expect(
      await choisirAppareil({ ...session(), contexte }, true),
    ).toBeUndefined();
  }
  expect(await reprendreAppareil()).toBeUndefined();
  await effacerAppareil();
  expect(await indexedDB.databases()).toHaveLength(0);
});

it("retrouve vues, corps assainis, position et révision après réouverture et évince les plus anciens", async () => {
  const s = session();
  const { choisirAppareil } = await import("./cache");
  const cache = await choisirAppareil(s, true);
  expect(cache).toBeDefined();
  for (let i = 0; i < 35; i++) {
    cache?.ecrire("fil", String(i), { id: i });
  }
  cache?.ecrire("repere", "reception", {
    section: "deja_vus",
    ancre: { fil: "f", decalage: 56 },
  });
  cache?.ecrire("corps", "m", {
    etat: "disponible",
    contenu: { html: "<p>Lettre</p>" },
  });
  cache?.ecrire("revision", "compte", 4);
  await donnees();
  vi.resetModules();
  vi.stubGlobal("performance", {
    getEntriesByType: () => [
      { serverTiming: [{ name: "pli", description: s.contexte }] },
    ],
  });
  const { reprendreAppareil } = await import("./cache");
  const copie = await reprendreAppareil();
  expect(copie?.cache.prendre("fil", "0")).toBeUndefined();
  expect(copie?.cache.prendre("fil", "34")?.valeur).toEqual({ id: 34 });
  expect(copie?.cache.prendre("repere", "reception")?.valeur).toEqual({
    section: "deja_vus",
    ancre: { fil: "f", decalage: 56 },
  });
  expect(copie?.cache.prendre("corps", "m")?.date).toBeGreaterThan(0);
  expect(copie?.cache.prendre("revision", "compte")?.valeur).toBe(4);
  expect(copie?.cache.sature()).toBe(false);
});

it("une nouvelle révision du tri écarte les anciennes lignes avant tout rendu", async () => {
  const { choisirAppareil, reprendreAppareil } = await import("./cache");
  const ancien = await choisirAppareil(session(), true);
  ancien?.ecrire("vue", "flux", "expéditeur refusé");
  let description = session(1, 2, 4).contexte;
  vi.stubGlobal("performance", {
    getEntriesByType: () => [{ serverTiming: [{ name: "pli", description }] }],
  });
  const nouveau = await reprendreAppareil();
  expect(nouveau?.cache.prendre("vue", "flux")).toBeUndefined();
  ancien?.ecrire("vue", "flux", "écriture périmée");
  expect(ancien?.prendre("vue", "flux")).toBeUndefined();
  expect(await donnees()).toHaveLength(0);
  description = session(4, 5, 4).contexte;
  expect(await reprendreAppareil()).toBeUndefined();
  description = undefined;
  expect(await reprendreAppareil()).toBeUndefined();
});

it("mémorise les révisions des pages sans avancer la dernière révision confirmée du compte", async () => {
  const { choisirAppareil } = await import("./cache");
  const disque = await choisirAppareil(session(), true);
  const { creerCourrier } = await import("./vues");
  const { page, fil } = await import("../../tests/fils");
  const copie = { ...page([fil("lettre", 140)]), compte: 2 };
  disque?.ecrire("vue", "reception", copie);
  disque?.ecrire("revision", "compte", 2);
  disque?.ecrire("repere", "reception", { section: "deja_vus", fil: "lettre" });
  const courrier = creerCourrier(2, false, disque);
  const entree = courrier.obtenirVue("reception");
  expect(entree.repere.section).toBe("deja_vus");
  expect(entree.etat()).toMatchObject({
    perime: true,
    dateCache: expect.any(Number),
    valeur: copie,
  });
  if (!disque)
    throw new Error("L’appareil de confiance doit disposer du cache.");
  const ecritures = vi.spyOn(disque, "ecrire");
  for (const revision of [0, 0, 4, 4, 3, 7]) {
    ecritures.mockClear();
    vi.stubGlobal("fetch", async () =>
      Response.json({ ...copie, vue: "reception", revision }),
    );
    await entree.charger();
    expect(disque?.prendre("vue", "reception")?.valeur).toMatchObject({
      revision,
    });
    expect(disque?.prendre<number>("revision", "compte")?.valeur).toBe(2);
    expect(
      ecritures.mock.calls.filter(([groupe]) => groupe === "revision"),
    ).toEqual([]);
  }
  entree.repere.fil = "nouvelle-lettre";
  entree.sauverRepere();
  expect(disque?.prendre("repere", "reception")?.valeur).toMatchObject({
    fil: "nouvelle-lettre",
  });
});

it("un instantané écarte les lectures et conserve la position et les commandes de ce compte", async () => {
  const { choisirAppareil, confirmerAppareil, effacerAppareil } = await import(
    "./cache"
  );
  const c = await choisirAppareil(session(), true);
  c?.ecrire("vue", "reception", "ligne");
  c?.ecrire("repere", "reception", "ancre");
  c?.ecrire("operation", "stable", { type: "etoile" });
  expect(c?.toutes("vue")).toEqual([["reception", "ligne"]]);
  c?.oublierLectures();
  expect(c?.prendre("vue", "reception")).toBeUndefined();
  expect(c?.prendre("repere", "reception")?.valeur).toBe("ancre");
  expect(c?.toutes("operation")).toHaveLength(1);
  const nouveau = await confirmerAppareil(session(1, 2, 4));
  expect(nouveau?.toutes("operation")).toEqual([
    ["stable", { type: "etoile" }],
  ]);
  c?.retirer("operation", "stable");
  nouveau?.retirer("operation", "stable");
  expect(await donnees()).toHaveLength(0);
  nouveau?.ecrire("operation", "autre", 42);
  await effacerAppareil();
  expect(await donnees()).toEqual([]);
});

it("la fermeture et le changement de propriétaire révoquent aussi les poignées déjà ouvertes", async () => {
  const { choisirAppareil, confirmerAppareil, effacerAppareil } = await import(
    "./cache"
  );
  const meme = session();
  const premier = await choisirAppareil(meme, true);
  premier?.ecrire("corps", "1", "privé");
  expect((await confirmerAppareil(meme))?.espace).toBe(premier?.espace);
  expect(await confirmerAppareil(session(7, 2))).toBeUndefined();
  expect(await donnees()).toHaveLength(0);
  const deux = await choisirAppareil(meme, true);
  deux?.ecrire("vue", "reception", 2);
  const trois = await choisirAppareil(session(4, 5), true);
  expect(trois?.prendre("vue", "reception")).toBeUndefined();
  trois?.ecrire("vue", "reception", 3);
  await effacerAppareil();
  trois?.ecrire("vue", "reception", 4);
  expect(await donnees()).toEqual([]);
});

it.each(["retrait", "purge"])(
  "écarte la copie en mémoire si IndexedDB refuse son %s",
  async (action) => {
    const { choisirAppareil } = await import("./cache");
    const c = await choisirAppareil(session(), true);
    if (!c) throw Error("Appareil de test non disponible.");
    c.ecrire("vue", "flux", "ancienne page");
    c.ecrire("operation", "op", "à reprendre");
    await donnees();
    const suppression = vi
      .spyOn(IDBObjectStore.prototype, "delete")
      .mockImplementationOnce(() => {
        throw new DOMException("Stockage suspendu", "InvalidStateError");
      });
    try {
      if (action === "retrait") c.retirer("vue", "flux");
      else c.oublierLectures();
      expect(c.prendre("vue", "flux")).toBeUndefined();
      expect(c.prendre("operation", "op")?.valeur).toBe("à reprendre");
      await vi.waitFor(() => expect(c.sature()).toBe(true));
    } finally {
      suppression.mockRestore();
    }
  },
);

it("continue en mémoire si la transaction échoue et accepte un nouveau consentement après une panne d’ouverture", async () => {
  const { choisirAppareil } = await import("./cache");
  const usine = indexedDB;
  vi.stubGlobal("indexedDB", {
    open() {
      throw new Error("Stockage désactivé");
    },
  });
  expect(await choisirAppareil(session(), true)).toBeUndefined();
  vi.stubGlobal("indexedDB", usine);
  const c = await choisirAppareil(session(), true);
  expect(c).toBeDefined();
  expect(await c?.ecrire("vue", "reception", () => {})).toBe(false);
  await vi.waitFor(() => expect(c?.sature()).toBe(true));
  c?.ecrire("vue", "reception", "courrier");
  expect(c?.prendre("vue", "reception")?.valeur).toBe("courrier");
  expect(await donnees()).toHaveLength(1);
});

it("une relecture des brouillons respecte une frappe plus récente et retire la copie acquittée ailleurs", async () => {
  const { choisirAppareil } = await import("./cache");
  const c = await choisirAppareil(session(), true);
  if (!c) throw Error("Appareil de test indisponible");
  await c.ecrire("brouillon", "a", { revision: "1" });
  const lecture = c.releverBrouillons();
  const ecriture = c.ecrire("brouillon", "a", { revision: "2" });
  await lecture;
  expect(c.prendre("brouillon", "a")?.valeur).toEqual({ revision: "2" });
  await ecriture;
  vi.resetModules();
  const autre = await (await import("./cache")).confirmerAppareil(session());
  await autre?.acquitterBrouillon("a", "2");
  await c.releverBrouillons();
  expect(c.prendre("brouillon", "a")).toBeUndefined();
});

it("signale une panne lors de l’acquittement et retrouve la copie durable", async () => {
  const { choisirAppareil } = await import("./cache");
  const c = await choisirAppareil(session(), true);
  if (!c) throw Error("Appareil de test indisponible");
  await c.ecrire("brouillon", "a", { revision: "1" });
  const lecture = vi
    .spyOn(IDBObjectStore.prototype, "get")
    .mockImplementationOnce(() => {
      throw new DOMException("Lecture suspendue", "InvalidStateError");
    });
  try {
    await c.acquitterBrouillon("a", "1");
    expect(c.sature()).toBe(true);
    await c.releverBrouillons();
    expect(c.prendre("brouillon", "a")?.valeur).toEqual({ revision: "1" });
  } finally {
    lecture.mockRestore();
  }
});

it("un appareil verrouillé attend une authentification même avec un document précédemment validé", async () => {
  const { choisirAppareil, reprendreAppareil, verrouillerAppareil } =
    await import("./cache");
  await verrouillerAppareil();
  const s = session();
  await choisirAppareil(s, true);
  const stocker = vi.spyOn(Storage.prototype, "setItem");
  try {
    await verrouillerAppareil();
    await verrouillerAppareil();
    expect(stocker).toHaveBeenCalledTimes(1);
    vi.stubGlobal("performance", {
      getEntriesByType: () => [
        { serverTiming: [{ name: "pli", description: s.contexte }] },
      ],
    });
    expect(await reprendreAppareil()).toBeUndefined();
  } finally {
    stocker.mockRestore();
  }
});

it("une lecture de brouillon en cours perd accès au texte dès le verrouillage", async () => {
  const { choisirAppareil, verrouillerAppareil } = await import("./cache");
  const c = await choisirAppareil(session(), true);
  if (!c) throw Error("Appareil de test indisponible");
  await c.ecrire("brouillon", "a", { revision: "1" });
  const lecture = c.relireBrouillon("a");
  const releve = c.releverBrouillons();
  await verrouillerAppareil();
  await releve;
  expect(await lecture).toBeUndefined();
  const chargements = vi.spyOn(IDBObjectStore.prototype, "getAll");
  try {
    await c.releverBrouillons();
    expect(chargements).not.toHaveBeenCalled();
  } finally {
    chargements.mockRestore();
  }
});

it("refuse un ancien consentement incomplet avant d’ouvrir ou de verrouiller une boîte", async () => {
  const { APPAREIL, basculerAppareil, verrouillerAppareil } = await import(
    "./cache"
  );
  for (const invalide of [
    { ...session(), appareil: 87 },
    { appareil: "appareil", account_id: 2, expires_at: duree },
  ]) {
    localStorage.setItem(APPAREIL, JSON.stringify(invalide));
    expect(await basculerAppareil(session(1, 3))).toBeUndefined();
    await expect(verrouillerAppareil()).resolves.toBeUndefined();
  }
  expect(await indexedDB.databases()).toEqual([]);
});

it("relit le brouillon qu’un second onglet a changé et accepte deux confirmations de la même copie", async () => {
  const { choisirAppareil } = await import("./cache");
  const premier = await choisirAppareil(session(), true);
  if (!premier) throw Error("La copie du premier onglet doit être ouverte");
  await premier.ecrire("brouillon", "fil", { revision: "1" });
  vi.resetModules();
  const { confirmerAppareil } = await import("./cache");
  const second = await confirmerAppareil(session());
  if (!second) throw Error("La copie du second onglet doit être ouverte");
  await second.ecrire("brouillon", "fil", { revision: "2" });
  expect(await premier.relireBrouillon("fil")).toEqual({ revision: "2" });
  expect(premier.prendre("brouillon", "fil")?.valeur).toEqual({
    revision: "2",
  });
  await Promise.all([
    premier.acquitterBrouillon("fil", "2"),
    second.acquitterBrouillon("fil", "2"),
  ]);
  expect(await premier.relireBrouillon("fil")).toBeUndefined();
  await premier.acquitterBrouillon("fil", "2");
  expect(await donnees()).toEqual([]);
});

it("ne retient comme appareil de confiance que celui que la session a choisi ainsi", async () => {
  const { appareilDeConfiance, choisirAppareil, effacerAppareil } =
    await import("./cache");
  expect(appareilDeConfiance()).toBe(false);
  await choisirAppareil(session(), false);
  expect(appareilDeConfiance()).toBe(false);
  await choisirAppareil(session(), true);
  expect(appareilDeConfiance()).toBe(true);
  await effacerAppareil();
  expect(appareilDeConfiance()).toBe(false);
});

it("une boîte liée renouvelée reste lisible après l’ancienne échéance sans autoriser la première boîte", async () => {
  const { APPAREIL, choisirAppareil, basculerAppareil, confirmerAppareil } =
    await import("./cache");
  await choisirAppareil(session(), true);
  await basculerAppareil(session(1, 3));
  await confirmerAppareil(session());
  expect(JSON.parse(localStorage.getItem(APPAREIL) || "{}").account_id).toBe(3);
  const copie = await confirmerAppareil(session(1, 2, 3, duree + 600));
  await copie?.ecrire("vue", "reception", "lettre");
  const maintenant = vi.spyOn(Date, "now").mockReturnValue((duree + 1) * 1000);
  try {
    expect(copie?.autorise()).toBe(true);
    expect(copie?.prendre("vue", "reception")?.valeur).toBe("lettre");
    const autorisations = JSON.parse(localStorage.getItem(APPAREIL) || "{}");
    expect(autorisations.account_id).toBe(2);
    expect(autorisations.liees["3"].expires_at).toBe(duree);
  } finally {
    maintenant.mockRestore();
  }
});
