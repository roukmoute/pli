import { afterEach, expect, it, vi } from "vitest";
import { creerLien, listerLiens, revoquerLien } from "./liens";

afterEach(() => {
  vi.unstubAllGlobals();
});

function serveur(reponse: () => Response) {
  const appels: [string, string | undefined, unknown][] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      appels.push([url, init.method, init.body]);
      return reponse();
    }),
  );
  return appels;
}

const cree = {
  id: "l1",
  chemin: `/p/${"a".repeat(64)}`,
  cree_a: 1_800_000_000,
  expire_a: 1_800_604_800,
};
const lien = { id: "l1", cree_a: 1, expire_a: 2, revoque_a: null };

it("crée, liste et révoque les liens d’un fichier", async () => {
  let corps: unknown = cree;
  const appels = serveur(() =>
    corps === null ? new Response(null, { status: 204 }) : Response.json(corps),
  );
  expect(await creerLien("f/1", 30)).toEqual(cree);
  corps = [lien];
  expect(await listerLiens("f/1")).toEqual([lien]);
  corps = null;
  await revoquerLien("f/1", "l/1");
  expect(appels).toEqual([
    ["/api/v1/files/f%2F1/links", "POST", JSON.stringify({ jours: 30 })],
    ["/api/v1/files/f%2F1/links", "GET", undefined],
    ["/api/v1/files/f%2F1/links/l%2F1", "DELETE", undefined],
  ]);
});

it("refuse une réponse de forme inattendue", async () => {
  for (const corps of [
    null,
    { ...cree, id: 1 },
    { ...cree, chemin: "/api/v1/files" },
    { ...cree, chemin: 3 },
    { ...cree, cree_a: "1" },
    { ...cree, expire_a: null },
  ]) {
    serveur(() => Response.json(corps));
    await expect(creerLien("f", 7)).rejects.toThrow(
      "Réponse inattendue du partage.",
    );
  }
  for (const corps of [
    {},
    [null],
    [{ ...lien, id: 1 }],
    [{ ...lien, cree_a: "1" }],
    [{ ...lien, expire_a: "2" }],
    [{ ...lien, revoque_a: "non" }],
  ]) {
    serveur(() => Response.json(corps));
    await expect(listerLiens("f")).rejects.toThrow(
      "Réponse inattendue du partage.",
    );
  }
});
