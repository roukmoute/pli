import { flush } from "solid-js";
import { expect, it } from "vitest";
import { choisirLangue } from "../i18n";
import { ecrireOctets, ecrireTaille } from "./taille";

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

it("écrit les tailles et les octets dans la langue choisie", () => {
  expect(ecrireOctets(6)).toBe("6 o");
  expect(ecrireOctets(1234)).toBe("1 234 o");
  choisirLangue("en");
  flush();
  try {
    expect([512, 1536, 1024 * 1024, 3_670_016].map(ecrireTaille)).toEqual([
      "512 B",
      "1.5 KB",
      "1 MB",
      "3.5 MB",
    ]);
    expect(ecrireOctets(1234)).toBe("1,234 B");
  } finally {
    choisirLangue("fr");
    flush();
  }
  expect(ecrireTaille(1536)).toBe("1,5 ko");
});
