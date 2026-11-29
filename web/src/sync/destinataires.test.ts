import { describe, expect, it } from "vitest";
import type { Destinataires } from "./brouillons-api";
import { inserer, retirer } from "./destinataires";

const zoe = { address: "zoe@exemple.test", name: "Zoé Müller" };
const bob = { address: "bob@exemple.test", name: null };
const lea = { address: "lea@exemple.test", name: "Léa" };
const base: Destinataires = { to: [zoe, bob], cc: [lea], bcc: [] };

describe("inserer", () => {
  it("place les nouveaux destinataires au rang donné sans toucher aux autres champs", () => {
    const carla = { address: "carla@exemple.test", name: null };
    const dan = { address: "dan@exemple.test", name: "Dan" };
    expect(inserer(base, "to", 1, [carla, dan])).toEqual({
      destinataires: { to: [zoe, carla, dan, bob], cc: [lea], bcc: [] },
      doublons: [],
    });
    expect(inserer(base, "bcc", 0, [carla]).destinataires).toEqual({
      to: [zoe, bob],
      cc: [lea],
      bcc: [carla],
    });
    expect(inserer(base, "to", 2, [carla]).destinataires.to).toEqual([
      zoe,
      bob,
      carla,
    ]);
    // La lettre d’origine n’est pas modifiée.
    expect(base.to).toEqual([zoe, bob]);
  });

  it("signale un destinataire déjà présent dans ce champ ou dans un autre", () => {
    const carla = { address: "carla@exemple.test", name: null };
    const zoeBis = { address: "ZOE@Exemple.test", name: null };
    const leaBis = { address: "lea@exemple.test", name: "Léa Durand" };
    const carlaBis = { address: "Carla@exemple.test", name: "Carla" };
    expect(inserer(base, "bcc", 0, [zoeBis, carla, leaBis, carlaBis])).toEqual({
      destinataires: { to: [zoe, bob], cc: [lea], bcc: [carla] },
      doublons: [zoeBis, leaBis, carlaBis],
    });
  });
});

describe("retirer", () => {
  it("retire le seul destinataire du rang donné", () => {
    expect(retirer(base, "to", 0)).toEqual({ to: [bob], cc: [lea], bcc: [] });
    expect(retirer(base, "to", 1)).toEqual({ to: [zoe], cc: [lea], bcc: [] });
    expect(retirer(base, "cc", 0)).toEqual({ to: [zoe, bob], cc: [], bcc: [] });
    expect(base.to).toEqual([zoe, bob]);
  });
});
