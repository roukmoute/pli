import { expect, it } from "vitest";
import { empreinteLisible } from ".";

it("groupe une empreinte par quatre, et rend une empreinte vide telle quelle", () => {
  expect(empreinteLisible("ABCD1234EF56")).toBe("ABCD 1234 EF56");
  expect(empreinteLisible("")).toBe("");
});
