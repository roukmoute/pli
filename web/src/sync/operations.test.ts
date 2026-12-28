import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { flush } from "solid-js";
import { expect, it, vi } from "vitest";
import { reponseRetenue } from "../../tests/reponse-retenue";
import { creerOperations, type Intention } from "./operations";

const ID = "0190a1b2-0000-7000-8000-00000000000a";
const etoiler: Intention = {
  type: "etoile",
  vue: "reception",
  cibles: ["a", "b"],
};
const envoi = { ...etoiler, id: ID };
const coupure = new TypeError("réseau coupé");

function operation(etat: string, ...resultats: [string, string][]) {
  return Response.json({
    id: ID,
    type: "etoile",
    etat,
    revision: 7,
    resultats: resultats.map(([id, etat]) => ({ id, etat })),
  });
}
const enAttente = () =>
  operation("en_attente", ["a", "en_attente"], ["b", "en_attente"]);
const confirmee = () =>
  operation("confirmee", ["a", "confirme"], ["b", "confirme"]);
const refus = (status: number) =>
  Response.json({ code: "refus", message: "Refus." }, { status });

// Chaque appel reçoit la réponse suivante. Une erreur simule une coupure.
function serveur(...reponses: (Response | Error | Promise<Response>)[]) {
  const appels: [string, string, unknown][] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      appels.push([
        String(init.method),
        url,
        init.body ? JSON.parse(String(init.body)) : undefined,
      ]);
      const suivante = reponses.shift();
      if (!suivante) throw new Error(`Appel inattendu ${url}`);
      if (suivante instanceof Error) throw suivante;
      return suivante;
    }),
  );
  return appels;
}

function preparer() {
  vi.spyOn(crypto, "randomUUID").mockReturnValue(ID);
  const pauses: number[] = [];
  const conclure = vi.fn(async () => {});
  const terminer = vi.fn();
  const operations = creerOperations(
    conclure,
    async (duree) => {
      pauses.push(duree);
    },
    undefined,
    undefined,
    () => terminer,
  );
  return { operations, conclure, pauses, terminer };
}

function file(operations: ReturnType<typeof preparer>["operations"]) {
  flush();
  return operations.enAttente();
}

const POST = ["POST", "/api/v1/operations", envoi];
const GET = ["GET", `/api/v1/operations/${ID}`, undefined];

it("montre l’intention avant toute réponse puis conclut avec les cibles confirmées", async () => {
  const retenue = reponseRetenue();
  const appels = serveur(
    retenue.promise,
    operation("confirmee", ["a", "confirme"], ["b", "refuse"]),
  );
  const { operations, conclure, pauses } = preparer();
  // La file garde l’intention jusqu’à ce que le cache ait reçu sa conclusion.
  conclure.mockImplementation(async () => {
    expect(operations.enAttente()).toEqual([envoi]);
  });
  expect(file(operations)).toEqual([]);
  const fin = operations.lancer(etoiler);
  expect(file(operations)).toEqual([envoi]);
  expect(appels).toEqual([POST]);
  retenue.resolve(enAttente());
  expect(await fin).toEqual(["b"]);
  expect(appels).toEqual([POST, GET]);
  expect(pauses).toEqual([300]);
  expect(conclure.mock.calls).toEqual([[envoi, ["a"], 7]]);
  expect(file(operations)).toEqual([]);
});

it("ne consulte pas une opération déjà conclue et garde les autres intentions en file", async () => {
  const retenue = reponseRetenue();
  const appels = serveur(retenue.promise, confirmee());
  const { operations, conclure } = preparer();
  const premiere = operations.lancer(etoiler);
  const seconde = operations.lancer({ ...etoiler, type: "sans_etoile" });
  expect(await seconde).toEqual([]);
  expect(file(operations)).toEqual([envoi]);
  retenue.resolve(operation("refusee", ["a", "refuse"], ["b", "absent"]));
  expect(await premiere).toEqual(["a", "b"]);
  expect(appels.map(([methode]) => methode)).toEqual(["POST", "POST"]);
  expect(conclure.mock.calls).toEqual([
    [{ ...envoi, type: "sans_etoile" }, ["a", "b"], 7],
    [envoi, [], 7],
  ]);
  expect(file(operations)).toEqual([]);
});

it("à la réouverture consulte d’abord la commande durable puis reprend son identifiant si elle manque", async () => {
  const stockage = new Map([[ID, envoi]]);
  const c = {
    toutes: () => [...stockage],
    ecrire: vi.fn(),
    retirer: (_g: string, id: string) => stockage.delete(id),
  };
  const { choisirAppareil } = await import("./cache");
  type Disque = NonNullable<Awaited<ReturnType<typeof choisirAppareil>>>;
  const conclure = vi.fn(async () => {});
  const operations = creerOperations(
    conclure,
    async () => {},
    c as unknown as Disque,
  );
  const appels = serveur(refus(404), confirmee());
  expect(appels).toHaveLength(0);
  const refusee = vi.fn();
  operations.reprendre(refusee);
  operations.reprendre(refusee);
  await vi.waitFor(() => expect(conclure).toHaveBeenCalledTimes(1));
  expect(appels.map(([m]) => m)).toEqual(["GET", "POST"]);
  expect(stockage.size).toBe(0);
  expect(conclure.mock.calls[0]).toEqual([envoi, ["a", "b"], 7]);
  // Toutes les cibles sont confirmées : rien n’est rendu.
  await Promise.resolve();
  expect(refusee).not.toHaveBeenCalled();
});

it("sans destinataire des refus, une reprise refusée se conclut sans erreur", async () => {
  const stockage = new Map([[ID, envoi]]);
  const c = {
    toutes: () => [...stockage],
    ecrire: vi.fn(),
    retirer: (_g: string, id: string) => stockage.delete(id),
  };
  const { choisirAppareil } = await import("./cache");
  type Disque = NonNullable<Awaited<ReturnType<typeof choisirAppareil>>>;
  const conclure = vi.fn(async () => {});
  const operations = creerOperations(
    conclure,
    async () => {},
    c as unknown as Disque,
  );
  serveur(refus(409));
  operations.reprendre();
  await vi.waitFor(() => expect(conclure).toHaveBeenCalledWith(envoi, [], 0));
  expect(stockage.size).toBe(0);
});

it("garde une intention pendant la coupure et la retire après un refus définitif à la reprise", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  const { choisirAppareil, effacerAppareil } = await import("./cache");
  const fin = Math.ceil(Date.now() / 1000) + 3600;
  const disque = await choisirAppareil(
    {
      account_id: 1,
      address: "recette@exemple.test",
      expires_at: fin,
      contexte: `1.1.0.${fin}`,
    },
    true,
  );
  if (!disque) throw Error("La file de test doit être disponible.");
  try {
    vi.spyOn(crypto, "randomUUID").mockReturnValue(ID);
    const lecture = reponseRetenue();
    const appels = serveur(coupure, refus(503), coupure, lecture.promise);
    const conclure = vi.fn();
    const terminer = vi.fn();
    const operations = creerOperations(
      conclure,
      async () => {},
      disque,
      undefined,
      () => terminer,
    );
    expect(await operations.lancer(etoiler)).toEqual([]);
    expect(terminer.mock.calls).toEqual([[0]]);
    expect(disque.prendre("operation", ID)?.valeur).toEqual(envoi);
    expect(conclure).not.toHaveBeenCalled();
    expect(file(operations)).toEqual([envoi]);
    const refusee = vi.fn();
    operations.reprendre(refusee);
    expect(file(operations)).toEqual([envoi]);
    expect(appels).toEqual([POST, POST, POST, GET]);
    lecture.resolve(refus(403));
    await vi.waitFor(() => expect(conclure).toHaveBeenCalledWith(envoi, [], 0));
    // L’intention rejouée et ses cibles refusées reviennent à l’appelant.
    await vi.waitFor(() =>
      expect(refusee).toHaveBeenCalledWith(envoi, ["a", "b"]),
    );
    expect(appels).toEqual([POST, POST, POST, GET]);
    expect(terminer.mock.calls).toEqual([[0]]);
    expect(disque.toutes("operation")).toEqual([]);
    expect(file(operations)).toEqual([]);
  } finally {
    await effacerAppareil();
  }
});

it("pannes : garde l’intention d’une session expirée pour la rejouer après la reconnexion", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  const { choisirAppareil, effacerAppareil } = await import("./cache");
  const fin = Math.ceil(Date.now() / 1000) + 3600;
  const disque = await choisirAppareil(
    {
      account_id: 1,
      address: "recette@exemple.test",
      expires_at: fin,
      contexte: `1.1.0.${fin}`,
    },
    true,
  );
  if (!disque) throw Error("La file de test doit être disponible.");
  try {
    vi.spyOn(crypto, "randomUUID").mockReturnValue(ID);
    // La session expire : rien n’est refusé, ni la vue rétablie, ni l’envoi répété.
    const appels = serveur(refus(401), refus(404), confirmee());
    const conclure = vi.fn();
    const operations = creerOperations(conclure, async () => {}, disque);
    expect(await operations.lancer(etoiler)).toEqual([]);
    expect(appels).toEqual([POST]);
    expect(conclure).not.toHaveBeenCalled();
    expect(disque.prendre("operation", ID)?.valeur).toEqual(envoi);
    expect(file(operations)).toEqual([envoi]);
    // Reconnecté, le rattrapage rejoue l’intention sous le même identifiant.
    operations.reprendre();
    await vi.waitFor(() =>
      expect(conclure).toHaveBeenCalledWith(envoi, ["a", "b"], 7),
    );
    expect(appels).toEqual([POST, GET, POST]);
    expect(disque.toutes("operation")).toEqual([]);
  } finally {
    await effacerAppareil();
  }
});

it("renvoie le même identifiant après une réponse perdue ou une panne du serveur", async () => {
  const appels = serveur(coupure, refus(500), confirmee());
  const { operations, conclure, pauses } = preparer();
  expect(await operations.lancer(etoiler)).toEqual([]);
  expect(appels).toEqual([POST, POST, POST]);
  expect(pauses).toEqual([300, 1200]);
  expect(conclure.mock.calls).toEqual([[envoi, ["a", "b"], 7]]);
});

it("abandonne après trois envois perdus et annule toutes les cibles", async () => {
  const appels = serveur(coupure, coupure, refus(503));
  const { operations, conclure, pauses } = preparer();
  expect(await operations.lancer(etoiler)).toEqual(["a", "b"]);
  expect(appels).toEqual([POST, POST, POST]);
  expect(pauses).toEqual([300, 1200]);
  expect(conclure.mock.calls).toEqual([[envoi, [], 0]]);
  expect(file(operations)).toEqual([]);
});

it("ne rejoue pas une demande que le serveur a refusée", async () => {
  for (const status of [400, 499]) {
    const appels = serveur(refus(status));
    const { operations, conclure, pauses } = preparer();
    expect(await operations.lancer(etoiler)).toEqual(["a", "b"]);
    expect(appels).toEqual([POST]);
    expect(pauses).toEqual([]);
    expect(conclure.mock.calls).toEqual([[envoi, [], 0]]);
  }
});

it("espace ses consultations et traverse une coupure pendant l’attente", async () => {
  const appels = serveur(
    enAttente(),
    enAttente(),
    coupure,
    refus(503),
    enAttente(),
    enAttente(),
    enAttente(),
    confirmee(),
  );
  const { operations, conclure, pauses } = preparer();
  expect(await operations.lancer(etoiler)).toEqual([]);
  expect(appels).toEqual([POST, GET, GET, GET, GET, GET, GET, GET]);
  expect(pauses).toEqual([300, 600, 1200, 2400, 4800, 5000, 5000]);
  expect(conclure.mock.calls).toEqual([[envoi, ["a", "b"], 7]]);
});

it("annule l’action quand l’opération devient introuvable", async () => {
  const appels = serveur(enAttente(), refus(404));
  const { operations, conclure } = preparer();
  expect(await operations.lancer(etoiler)).toEqual(["a", "b"]);
  expect(appels).toEqual([POST, GET]);
  // La révision reçue à l’envoi reste connue.
  expect(conclure.mock.calls).toEqual([[envoi, [], 7]]);
});

it("rend l’état d’avant quand l’opération passe à vérifier après une renumérotation", async () => {
  const appels = serveur(
    enAttente(),
    operation("a_verifier", ["a", "en_attente"], ["b", "en_attente"]),
  );
  const { operations, conclure } = preparer();
  expect(await operations.lancer(etoiler)).toEqual(["a", "b"]);
  expect(appels).toEqual([POST, GET]);
  expect(conclure.mock.calls).toEqual([[envoi, [], 7]]);
});

it("répartit plus de cent cibles en opérations de cent", async () => {
  const cibles = Array.from({ length: 201 }, (_, rang) => `fil-${rang}`);
  const lots: string[][] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      const demande = JSON.parse(String(init.body));
      lots.push(demande.cibles);
      return Response.json({
        ...demande,
        etat: "confirmee",
        revision: 7,
        // Le dernier fil de chaque opération est refusé.
        resultats: demande.cibles.map((id: string, rang: number) => ({
          id,
          etat: rang + 1 === demande.cibles.length ? "refuse" : "confirme",
        })),
      });
    }),
  );
  const { operations, conclure, terminer } = preparer();
  expect(await operations.lancer({ ...etoiler, cibles })).toEqual([
    "fil-99",
    "fil-199",
    "fil-200",
  ]);
  expect(terminer.mock.calls).toEqual([[198]]);
  expect(lots.map((lot) => lot.length)).toEqual([100, 100, 1]);
  expect(lots.flat()).toEqual(cibles);
  expect(conclure).toHaveBeenCalledTimes(3);
  // Deux lots pleins : aucune opération vide ne part après le dernier.
  lots.length = 0;
  await operations.lancer({ ...etoiler, cibles: cibles.slice(1) });
  expect(lots.map((lot) => lot.length)).toEqual([100, 100]);
});
