import { expect, it, vi } from "vitest";
import { fil, page } from "../../tests/fils";
import {
  appliquerChangements,
  type Changements,
  ecouterCompte,
  lireChangements,
} from "./evenements";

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

it("contrôle le compte et les révisions de la réponse", async () => {
  let reponse = lot;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(reponse)),
  );
  expect(await lireChangements(3, 7)).toEqual(lot);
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

it("cesse le sondage de repli à la fermeture", () => {
  vi.useFakeTimers();
  try {
    vi.stubGlobal("EventSource", vi.fn());
    vi.stubGlobal("BroadcastChannel", undefined);
    const relever = vi.fn();
    const arreter = ecouterCompte(3, relever);
    vi.advanceTimersByTime(5000);
    expect(relever).toHaveBeenCalledTimes(1);
    arreter();
    vi.advanceTimersByTime(5000);
    expect(relever).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});
