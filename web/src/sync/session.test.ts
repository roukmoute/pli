import { expect, it, vi } from "vitest";
import { sessionDuCompte } from "./api";
import { lireSession } from "./session";

const session = { account_id: 2, address: "bob@recette.test", expires_at: 100 };
it("une lecture de contrôle n’annonce aucune activité par défaut", async () => {
  const appel = vi
    .fn<typeof fetch>()
    .mockImplementation(async () => Response.json(session));
  vi.stubGlobal("fetch", appel);
  await lireSession();
  await sessionDuCompte(2);
  expect(appel).toHaveBeenCalledTimes(2);
  for (const [, init] of appel.mock.calls) {
    expect(new Headers(init?.headers).get("X-Pli-Activite")).toBeNull();
  }
});

it.each([
  null,
  "session",
  {},
  { ...session, account_id: "1" },
  { ...session, address: false },
  { ...session, expires_at: "demain" },
])("rejette les sessions illisibles (%j)", async (body) => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(body)));
  await expect(lireSession()).rejects.toThrow("Session illisible.");
});

it("garde les boîtes à reconnecter lisibles de la session et tait une liste vide", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      Response.json({
        ...session,
        a_reconnecter: [
          { id: 3, adresse: "carol@recette.test" },
          { id: "4", adresse: "dana@recette.test" },
          { id: 5 },
          null,
        ],
      }),
    ),
  );
  expect(await lireSession()).toEqual({
    ...session,
    a_reconnecter: [{ id: 3, adresse: "carol@recette.test" }],
  });
  for (const a_reconnecter of [[], "carol", [null]]) {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json({ ...session, a_reconnecter })),
    );
    expect(await lireSession()).toEqual(session);
  }
});

it("distingue la lettre nouvelle, lue et retirée pour cette boîte", async () => {
  function lire(lettre: object) {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json({ ...session, ...lettre })),
    );
    return lireSession();
  }
  expect(
    await lire({ recyclage_recu_le: 100, recyclage_a_presenter: true }),
  ).toEqual({ ...session, lettreRecyclage: { recu: 100, nouvelle: true } });
  for (const etat of [
    {},
    { recyclage_a_presenter: 1 },
    { recyclage_a_presenter: false },
  ]) {
    expect(await lire({ recyclage_recu_le: 100, ...etat })).toEqual({
      ...session,
      lettreRecyclage: { recu: 100, nouvelle: false },
    });
  }
  expect(await lire({ recyclage_recu_le: "hier" })).toEqual(session);
});
