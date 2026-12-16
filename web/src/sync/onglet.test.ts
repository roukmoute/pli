import { afterEach, expect, it } from "vitest";
import { reprendreCommune, retenirCommune } from "./onglet";

const CLE = "pli.reception-commune";

afterEach(() => {
  sessionStorage.clear();
});

it("rend une seule fois la sélection et la position de la Réception réunie", () => {
  retenirCommune({ choisis: ["1:bleu", "2:vert"], haut: 240 });
  expect(reprendreCommune()).toEqual({
    choisis: ["1:bleu", "2:vert"],
    haut: 240,
  });
  expect(sessionStorage.getItem(CLE)).toBeNull();
  expect(reprendreCommune()).toBeUndefined();
});

it.each([
  ["illisible", "{"],
  ["sans sélection", '{"haut":0}'],
  ["aux identifiants non textuels", '{"choisis":[1],"haut":0}'],
  ["sans position", '{"choisis":[]}'],
  ["vide", "null"],
])("ne rend rien d’une reprise %s, et l’efface", (_cas, valeur) => {
  sessionStorage.setItem(CLE, valeur);
  expect(reprendreCommune()).toBeUndefined();
  expect(sessionStorage.getItem(CLE)).toBeNull();
});
