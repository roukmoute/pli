import { expect, it, vi } from "vitest";
import { agirAccueil, lireAccueil } from "./bienvenue";
import { lireSession } from "./session";

const attente = [{ sujet: "bienvenue", recu: null, lecture: null }];
it("une invitation est explicite et ne se confond pas avec une lettre", async () => {
  const session = {
    account_id: 2,
    address: "lea@exemple.test",
    expires_at: 100,
  };
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json({ ...session, bienvenue: attente })),
  );
  expect(await lireSession()).toEqual({ ...session, bienvenue: "visite" });
  expect(lireAccueil({})).toEqual([]);
  expect(
    lireAccueil([
      null,
      {},
      { sujet: "inconnu", recu: 123 },
      { sujet: "tri", recu: null },
      { sujet: "bienvenue", recu: "invalide" },
    ]),
  ).toEqual([]);
  expect(
    lireAccueil([
      { sujet: "bienvenue", recu: 17, lecture: 40 },
      { sujet: "suivi", recu: 20, lecture: null },
    ]),
  ).toEqual([
    { sujet: "bienvenue", recu: 17, lecture: 40, nouvelle: false },
    { sujet: "suivi", recu: 20, nouvelle: true },
  ]);
});
it("n’annonce pas une réponse au tri si la visite attend encore une décision", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json(attente)));
  await expect(agirAccueil({ action: "passer" })).rejects.toThrow();
});
