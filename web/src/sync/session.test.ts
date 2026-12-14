import { expect, it, vi } from "vitest";
import { lireSession } from "./session";

const session = { account_id: 2, address: "bob@recette.test", expires_at: 100 };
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
