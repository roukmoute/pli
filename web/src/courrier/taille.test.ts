import { expect, it } from "vitest";
import { ecrireTaille } from "./taille";

it("écrit une taille en octets, en kilo-octets ou en méga-octets", () => {
  expect(
    [0, 1, 1023, 1024, 1536, 1024 * 1024 - 1, 1024 * 1024, 26_214_400].map(
      ecrireTaille,
    ),
  ).toEqual([
    "0 o",
    "1 o",
    "1023 o",
    "1 ko",
    "1,5 ko",
    "1 024 ko",
    "1 Mo",
    "25 Mo",
  ]);
  expect(ecrireTaille(3_670_016)).toBe("3,5 Mo");
});
