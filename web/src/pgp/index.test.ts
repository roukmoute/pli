import { expect, it } from "vitest";
// Le chemin nomme le module : le banc de mutation y reconnaît l’import du fichier muté.
import { empreinteLisible } from "./index";

it("groupe une empreinte par quatre, et rend une empreinte vide telle quelle", () => {
  expect(empreinteLisible("ABCD1234EF56")).toBe("ABCD 1234 EF56");
  expect(empreinteLisible("")).toBe("");
});
