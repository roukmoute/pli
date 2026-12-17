import { createSignal, flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { reponseRetenue } from "../../tests/reponse-retenue";
import { creerClassement } from "./classement";
import type { Tri } from "./tri";
import { type DecisionTri, lireDecision } from "./tri-api";

const caisse = "caisse@recette.test";
const decision: DecisionTri = {
  adresse: caisse,
  etat: "accepte",
  destination: "justificatifs",
  revision: 4,
  date_decision: 9,
};
const regle = { ...decision, apercus: [], messages: [], suivant: null };

afterEach(() => {
  vi.unstubAllGlobals();
});

function ouvrir(lue: () => Promise<DecisionTri | undefined>) {
  const refus = { ids: [] as string[] };
  const partir = vi.fn(async () => refus.ids);
  const selectionDe = vi.fn(() => ({ partir }));
  const [avis, annoncer] = createSignal<ReturnType<Tri["avis"]>>();
  const tri = {
    accepterExpediteur: vi.fn(async () => {}),
    avis,
    fermerAvis: vi.fn(() => annoncer(undefined)),
  };
  const lire = vi.fn(lue);
  const classement = creerClassement(selectionDe, tri, lire);
  const dernier = () => {
    flush();
    return classement.dernier();
  };
  return {
    classement,
    dernier,
    refus,
    partir,
    selectionDe,
    tri,
    annoncer,
    lire,
  };
}

it("classe dès le geste, compte les refus et propose la décision de l’unique expéditeur", async () => {
  const { classement, dernier, refus, partir, selectionDe, lire } = ouvrir(
    async () => decision,
  );
  expect(dernier()).toBeUndefined();
  refus.ids = ["b"];
  await classement.classer("justificatifs", ["a", "b"], "reception", [
    caisse,
    caisse,
  ]);
  expect(selectionDe.mock.calls).toEqual([["justificatifs"]]);
  expect(partir.mock.calls).toEqual([
    ["changer_destination", ["a", "b"], undefined, "reception"],
  ]);
  expect(lire.mock.calls).toEqual([[caisse]]);
  expect(dernier()).toEqual({
    vers: "reception",
    classes: 1,
    refuses: 1,
    regle,
  });
  // Fermée, l’annonce disparaît.
  classement.fermer();
  expect(dernier()).toBeUndefined();
});

it("ne lit aucune décision sans expéditeur unique ni fil classé", async () => {
  const { classement, dernier, refus, lire } = ouvrir(async () => decision);
  await classement.classer("flux", ["a", "b"], "reception", [
    caisse,
    "lettre@recette.test",
  ]);
  expect(dernier()).toEqual({ vers: "reception", classes: 2, refuses: 0 });
  await classement.classer("flux", ["a"], "justificatifs", [null]);
  expect(dernier()).toEqual({ vers: "justificatifs", classes: 1, refuses: 0 });
  // Rien n’a été classé : il n’y a rien à étendre.
  refus.ids = ["a"];
  await classement.classer("flux", ["a"], "reception", [caisse]);
  expect(dernier()).toEqual({ vers: "reception", classes: 0, refuses: 1 });
  expect(lire).not.toHaveBeenCalled();
});

it("ne propose que la décision d’un expéditeur accepté qui envoie ailleurs", async () => {
  const lues: (DecisionTri | undefined | Error)[] = [
    undefined,
    { ...decision, etat: "refuse" },
    { ...decision, etat: "en_attente" },
    { ...decision, destination: "reception" },
    new Error("coupure"),
  ];
  for (const lue of lues) {
    const { classement, dernier, lire } = ouvrir(async () => {
      if (lue instanceof Error) throw lue;
      return lue;
    });
    await classement.classer("justificatifs", ["a"], "reception", [caisse]);
    expect(lire).toHaveBeenCalledTimes(1);
    expect(dernier()).toEqual({ vers: "reception", classes: 1, refuses: 0 });
  }
});

it("laisse l’annonce au dernier geste", async () => {
  // Le premier classement finit après le second : son résultat n’est plus attendu.
  const lente = reponseRetenue<string[]>();
  const premier = ouvrir(async () => decision);
  premier.partir.mockReturnValueOnce(lente.promise);
  const ancien = premier.classement.classer("flux", ["a"], "reception", [
    caisse,
  ]);
  await premier.classement.classer("flux", ["b"], "justificatifs", [null]);
  lente.resolve([]);
  await ancien;
  expect(premier.dernier()).toEqual({
    vers: "justificatifs",
    classes: 1,
    refuses: 0,
  });
  expect(premier.lire).not.toHaveBeenCalled();

  // La décision arrive après la fermeture de l’annonce : elle n’est plus proposée.
  const lecture = reponseRetenue<DecisionTri>();
  const second = ouvrir(() => lecture.promise);
  const classe = second.classement.classer("flux", ["a"], "reception", [
    caisse,
  ]);
  await vi.waitFor(() => expect(second.lire).toHaveBeenCalledTimes(1));
  second.classement.fermer();
  lecture.resolve(decision);
  await classe;
  expect(second.dernier()).toBeUndefined();
});

it("étend le classement aux prochains messages par un geste à part", async () => {
  const { classement, dernier, tri } = ouvrir(async () => decision);
  // Sans classement, il n’y a rien à étendre.
  await classement.etendre();
  await classement.classer("justificatifs", ["a"], "reception", [caisse]);
  expect(tri.accepterExpediteur).not.toHaveBeenCalled();

  const envoi = reponseRetenue<void>();
  tri.accepterExpediteur.mockReturnValueOnce(envoi.promise);
  const extension = classement.etendre();
  // L’extension est en cours : le second clic n’envoie rien.
  expect(dernier()).toEqual({
    vers: "reception",
    classes: 1,
    refuses: 0,
    regle,
    suite: "en_cours",
  });
  await classement.etendre();
  expect(tri.accepterExpediteur.mock.calls).toEqual([[regle, "reception"]]);
  envoi.resolve();
  await extension;
  expect(dernier()).toEqual({
    vers: "reception",
    classes: 1,
    refuses: 0,
    regle,
    suite: "enregistree",
  });
  expect(tri.fermerAvis).toHaveBeenCalledTimes(1);
  // Une fois enregistrée, elle ne se rejoue pas.
  await classement.etendre();
  expect(tri.accepterExpediteur).toHaveBeenCalledTimes(1);
});

it("dit quand la décision a changé entre-temps ou n’a pas pu être enregistrée", async () => {
  for (const type of ["conflit", "erreur"] as const) {
    const { classement, dernier, tri, annoncer } = ouvrir(async () => decision);
    await classement.classer("justificatifs", ["a"], "reception", [caisse]);
    tri.accepterExpediteur.mockImplementationOnce(async () => {
      annoncer(
        type === "conflit"
          ? { type, entree: regle }
          : { type, adresse: caisse },
      );
    });
    await classement.etendre();
    expect(dernier()?.suite).toBe(type);
    // L’avis du tri ne reste pas pour un autre écran.
    flush();
    expect(tri.avis()).toBeUndefined();
  }
});

it("oublie la suite d’une extension qu’un autre geste a remplacée", async () => {
  const { classement, dernier, tri } = ouvrir(async () => decision);
  await classement.classer("justificatifs", ["a"], "reception", [caisse]);
  const envoi = reponseRetenue<void>();
  tri.accepterExpediteur.mockReturnValueOnce(envoi.promise);
  const extension = classement.etendre();
  await classement.classer("flux", ["b"], "justificatifs", [null]);
  envoi.resolve();
  await extension;
  expect(dernier()).toEqual({ vers: "justificatifs", classes: 1, refuses: 0 });
});

it("lit la décision d’une adresse, absente ou illisible", async () => {
  const repondre = (reponse: Response) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => reponse),
    );
  repondre(Response.json(decision));
  expect(await lireDecision(caisse)).toEqual(decision);
  expect(vi.mocked(fetch).mock.calls[0][0]).toBe(
    "/api/v1/screener/decisions?adresse=caisse%40recette.test",
  );
  // Aucune décision pour cette adresse : il n’y a rien à modifier.
  const absente = { code: "expediteur_introuvable", message: "Absente." };
  repondre(Response.json(absente, { status: 404 }));
  expect(await lireDecision(caisse)).toBeUndefined();
  repondre(
    Response.json({ code: "panne", message: "Panne." }, { status: 500 }),
  );
  await expect(lireDecision(caisse)).rejects.toThrow("Panne.");
  for (const corps of [null, { adresse: caisse, revision: "4" }]) {
    repondre(Response.json(corps));
    await expect(lireDecision(caisse)).rejects.toThrow(
      "Décision de tri illisible.",
    );
  }
});

it("envoie ailleurs les prochains messages d’un expéditeur accepté, sans classer de fil", async () => {
  const { classement, dernier, tri, partir } = ouvrir(async () => decision);
  await classement.destiner(caisse, "reception");
  expect(partir).not.toHaveBeenCalled();
  expect(tri.accepterExpediteur.mock.calls).toEqual([[regle, "reception"]]);
  expect(dernier()).toEqual({
    vers: "reception",
    classes: 0,
    refuses: 0,
    regle,
    suite: "enregistree",
  });
});

it("ne change rien pour un expéditeur sans décision acceptée, ou devancé par un autre geste", async () => {
  for (const lue of [
    async () => ({ ...decision, etat: "refuse" as const }),
    async () => {
      throw new Error("Hors ligne");
    },
  ]) {
    const { classement, dernier, tri } = ouvrir(lue);
    await classement.destiner(caisse, "reception");
    expect(tri.accepterExpediteur).not.toHaveBeenCalled();
    expect(dernier()).toBeUndefined();
  }
  const lecture = reponseRetenue<DecisionTri | undefined>();
  const { classement, dernier, tri } = ouvrir(() => lecture.promise);
  const choix = classement.destiner(caisse, "reception");
  // Un classement arrivé entre-temps garde l’annonce.
  await classement.classer("flux", ["b"], "justificatifs", [null]);
  lecture.resolve(decision);
  await choix;
  expect(tri.accepterExpediteur).not.toHaveBeenCalled();
  expect(dernier()).toEqual({ vers: "justificatifs", classes: 1, refuses: 0 });
});
