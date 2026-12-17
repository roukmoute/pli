import { flush } from "solid-js";
import { afterEach, expect, it } from "vitest";
import {
  choisirReception,
  receptionDeLOnglet,
  reprendreCommune,
  retenirCommune,
} from "./onglet";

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

it("ne rend la reprise qu’à la liste réunie qui l’a laissée", () => {
  retenirCommune({ vue: "flux", choisis: ["1:bleu"], haut: 12 });
  expect(reprendreCommune()).toBeUndefined();
  expect(sessionStorage.getItem(CLE)).toBeNull();
  retenirCommune({ vue: "flux", choisis: ["1:bleu"], haut: 12 });
  expect(reprendreCommune("flux")).toEqual({ choisis: ["1:bleu"], haut: 12 });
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

it("garde la boîte choisie d’une liste à l’autre, jusqu’au retour à toutes", () => {
  expect(receptionDeLOnglet()).toBe("toutes");
  choisirReception("filtre");
  flush();
  expect(receptionDeLOnglet()).toBe("filtre");
  expect(sessionStorage.getItem("pli.reception.onglet")).toBe("filtre");
  choisirReception("toutes");
  flush();
  expect(receptionDeLOnglet()).toBe("toutes");
  expect(sessionStorage.getItem("pli.reception.onglet")).toBeNull();
});
