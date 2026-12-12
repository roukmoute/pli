import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { creerTrousseau, ouvrirBase } from "./trousseau";

const cle = (empreinte: string, ...adresses: string[]) => ({
  empreinte,
  adresses,
  armure: `-----BEGIN PGP PUBLIC KEY BLOCK-----\n${empreinte}\n-----END PGP PUBLIC KEY BLOCK-----`,
});

let reseau: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  reseau = vi.fn();
  vi.stubGlobal("fetch", reseau);
});
afterEach(() => vi.unstubAllGlobals());

it("garde par boîte la clé privée de chaque identité et les clés des correspondants", async () => {
  const base = ouvrirBase("pli-cles-essai");
  const alice = creerTrousseau(1, () => base);
  const bob = creerTrousseau(2, () => base);
  await alice.garderPrivee(
    "Alice@Recette.test",
    cle("A1", "alice@recette.test"),
  );
  await alice.garderPublique(
    cle("B1", "bob@recette.test", "bob@ailleurs.test"),
  );
  await bob.garderPublique(cle("C1", "carole@recette.test"));
  expect((await alice.privee("alice@recette.test"))?.empreinte).toBe("A1");
  expect((await alice.privees()).map((c) => c.adresse)).toEqual([
    "alice@recette.test",
  ]);
  expect(await bob.privees()).toEqual([]);
  expect(await bob.privee("alice@recette.test")).toBeUndefined();
  // Une clé vaut pour chacune de ses adresses, sans tenir compte de la casse.
  expect((await alice.publique("BOB@ailleurs.test"))?.empreinte).toBe("B1");
  expect((await alice.publiques()).map((c) => c.adresse)).toEqual([
    "bob@ailleurs.test",
    "bob@recette.test",
  ]);
  expect((await bob.publiques()).map((c) => c.adresse)).toEqual([
    "carole@recette.test",
  ]);
  // Une nouvelle clé remplace l’ancienne ; retirer n’ôte que l’adresse visée.
  await alice.garderPublique(cle("B2", "bob@recette.test"));
  expect((await alice.publique("bob@recette.test"))?.empreinte).toBe("B2");
  await alice.retirerPublique("bob@ailleurs.test");
  expect(await alice.publique("bob@ailleurs.test")).toBeUndefined();
  await alice.retirerPrivee("alice@recette.test");
  expect(await alice.privee("alice@recette.test")).toBeUndefined();
  // Rien de tout cela ne passe par le réseau.
  expect(reseau).not.toHaveBeenCalled();
});

it("ouvre sa propre base une seule fois, hors du cache du courrier", async () => {
  const ouverture = vi.spyOn(indexedDB, "open");
  const trousseau = creerTrousseau(1);
  await trousseau.garderPrivee(
    "alice@recette.test",
    cle("A1", "alice@recette.test"),
  );
  await trousseau.privee("alice@recette.test");
  expect(ouverture.mock.calls.map(([nom]) => nom)).toEqual(["pli-cles"]);
});
