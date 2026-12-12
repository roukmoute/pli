import { afterEach, expect, it } from "vitest";
import {
  formaterDans,
  fuseauLocal,
  fuseaux,
  instantDe,
  muraleDe,
} from "./fuseaux";

const utc = (...champs: [number, number, number, number, number]) =>
  Date.UTC(...champs) / 1000;

const listeNative = Object.getOwnPropertyDescriptor(Intl, "supportedValuesOf");
afterEach(() => {
  if (listeNative)
    Object.defineProperty(Intl, "supportedValuesOf", listeNative);
});

it("convertit l’heure murale d’un fuseau en instant UTC, heure d’été comprise", () => {
  expect(
    [
      ["2026-12-12", "09:00", "Europe/Paris"],
      ["2026-07-01", "09:00", "Europe/Paris"],
      ["2026-07-01", "09:00", "America/New_York"],
      ["2026-12-12", "23:30", "Asia/Kolkata"],
      ["2027-01-01", "00:00", "UTC"],
    ].map(([date, heure, fuseau]) => instantDe(date, heure, fuseau)),
  ).toEqual([
    utc(2026, 11, 12, 8, 0),
    utc(2026, 6, 1, 7, 0),
    utc(2026, 6, 1, 13, 0),
    utc(2026, 11, 12, 18, 0),
    utc(2027, 0, 1, 0, 0),
  ]);
});

it("décale une heure sautée au printemps et retient la seconde d’une heure doublée", () => {
  // Le 29 mars 2026, Paris passe de 2 h à 3 h : 2 h 30 n’existe pas.
  expect(instantDe("2026-03-29", "02:30", "Europe/Paris")).toBe(
    utc(2026, 2, 29, 1, 30),
  );
  expect(instantDe("2026-03-29", "03:30", "Europe/Paris")).toBe(
    utc(2026, 2, 29, 1, 30),
  );
  // Le 25 octobre 2026, 2 h 30 a lieu deux fois : à l’heure d’hiver, la seconde.
  expect(instantDe("2026-10-25", "02:30", "Europe/Paris")).toBe(
    utc(2026, 9, 25, 1, 30),
  );
});

it("rend l’heure murale et l’affichage d’un instant dans le fuseau choisi", () => {
  const instant = utc(2026, 11, 12, 23, 30);
  expect(muraleDe(instant, "Europe/Paris")).toEqual({
    date: "2026-12-13",
    heure: "00:30",
  });
  expect(muraleDe(instant, "America/Los_Angeles")).toEqual({
    date: "2026-12-12",
    heure: "15:30",
  });
  expect(formaterDans(instant, "Asia/Tokyo")).toMatch(
    /^dimanche 13 décembre 2026.*08:30$/,
  );
  expect(formaterDans(instant, "America/Los_Angeles")).toMatch(
    /^samedi 12 décembre 2026.*15:30$/,
  );
});

it("propose les fuseaux du navigateur, et toujours le sien", () => {
  expect(fuseaux()).toContain("Europe/Paris");
  expect(fuseaux()).toContain(fuseauLocal());
  Object.defineProperty(Intl, "supportedValuesOf", {
    configurable: true,
    value: () => ["Europe/Paris"],
  });
  expect(fuseaux()).toEqual(
    fuseauLocal() === "Europe/Paris"
      ? ["Europe/Paris"]
      : [fuseauLocal(), "Europe/Paris"],
  );
  Object.defineProperty(Intl, "supportedValuesOf", {
    configurable: true,
    value: undefined,
  });
  expect(fuseaux()).toEqual([fuseauLocal()]);
});
