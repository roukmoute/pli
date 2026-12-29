import { render } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { choisirLangue } from "../i18n";
import { choisirAffichage } from "../i18n/dates";
import * as fuseaux from "../sync/fuseaux";
import { DateCourrier, JoursCourrier } from "./DateCourrier";

afterEach(() => {
  vi.useRealTimers();
  choisirAffichage({ format: "24h" });
  choisirLangue("fr");
  flush();
});

function liste(
  maintenant: string,
  instants: string[],
  fuseau = "Europe/Paris",
) {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(maintenant));
  choisirAffichage({ format: "24h", fuseau });
  flush();
  const vue = render(() => (
    <JoursCourrier>
      {instants.map((iso) => (
        <DateCourrier instant={Date.parse(iso) / 1000} />
      ))}
    </JoursCourrier>
  ));
  const lignes = () => {
    flush();
    return Array.from(vue.container.querySelectorAll("time"));
  };
  return {
    lignes,
    dates: () => lignes().map((el) => el.textContent),
    fermer: vue.unmount,
  };
}

it("écrit l’heure du jour, celle de la veille et la date des autres jours, même au nouvel an", () => {
  const { lignes, dates } = liste("2027-01-01T10:00:00Z", [
    "2027-01-01T07:00:58Z",
    "2026-12-31T23:00:00Z",
    "2026-12-31T22:59:59Z",
    "2026-12-31T20:22:05Z",
    "2026-12-30T23:00:00Z",
    "2026-12-30T22:59:59Z",
    "2027-01-01T23:00:00Z",
  ]);
  expect(dates()).toEqual([
    "08:00",
    "00:00",
    "Hier à 23:59",
    "Hier à 21:22",
    "Hier à 00:00",
    "30/12/2026",
    "02/01/2027",
  ]);
  expect(lignes()[3].dateTime).toBe("2026-12-31T20:22:05.000Z");
  expect(lignes()[3].title).toBe("jeudi 31 décembre 2026 à 21:22");
});

function prochainReveil(delai: number) {
  const maintenant = Date.now();
  vi.advanceTimersToNextTimer();
  expect(Date.now() - maintenant).toBe(delai);
}

it("change les lignes déjà affichées au minuit de la boîte avec un seul réveil", () => {
  const { dates, fermer } = liste("2026-12-29T22:59:59Z", [
    "2026-12-29T07:00:00Z",
    "2026-12-28T20:22:00Z",
  ]);
  expect(dates()).toEqual(["08:00", "Hier à 21:22"]);
  expect(vi.getTimerCount()).toBe(1);
  prochainReveil(1000);
  expect(dates()).toEqual(["Hier à 08:00", "28/12/2026"]);
  prochainReveil(86400000);
  expect(dates()).toEqual(["29/12/2026", "28/12/2026"]);
  fermer();
  flush();
  expect(vi.getTimerCount()).toBe(0);
});

it.each([
  ["2026-03-28T23:00:00Z", "2026-03-28T22:59:59Z", 23, "28/03/2026"],
  ["2026-10-24T22:00:00Z", "2026-10-24T21:59:59Z", 25, "24/10/2026"],
] as const)(
  "suit un jour de durée variable à Paris à partir du %s",
  (debut, avant, duree, ancienne) => {
    const { dates } = liste(debut, [debut, avant]);
    expect(dates()).toEqual(["00:00", "Hier à 23:59"]);
    prochainReveil(duree * 3600000);
    expect(dates()).toEqual(["Hier à 00:00", ancienne]);
  },
);

it.each([
  ["America/Santiago", "2026-04-05T03:59:59Z", "00:00"],
  ["America/Santiago", "2026-09-06T03:59:59Z", "01:00"],
  ["Asia/Amman", "2021-10-28T20:59:59Z", "00:00"],
] as const)(
  "bascule au premier instant du jour même si minuit est sauté ou répété à %s",
  (zone, avant, heure) => {
    const debut = new Date(Date.parse(avant) + 1000).toISOString();
    const { dates } = liste(avant, [avant, debut], zone);
    expect(dates()[0]).toBe("23:59");
    prochainReveil(1000);
    expect(dates()).toEqual(["Hier à 23:59", heure]);
  },
);

it("suit le fuseau, la langue et le format des heures sans rouvrir le courrier", () => {
  const { dates, lignes } = liste(
    "2026-03-29T22:15:00Z",
    ["2026-03-29T19:22:00Z", "2026-03-27T06:00:00Z"],
    "UTC",
  );
  expect(dates()).toEqual(["19:22", "27/03/2026"]);
  choisirAffichage({ format: "12h", fuseau: "Europe/Paris" });
  choisirLangue("en");
  expect(dates()).toEqual(["Yesterday at 9:22 PM", "03/27/2026"]);
  expect(lignes()[0].title).toBe("Sunday, March 29, 2026 at 9:22 PM");
  choisirAffichage({ format: "24h", fuseau: "Pacific/Kiritimati" });
  expect(dates()).toEqual(["09:22", "03/27/2026"]);
  prochainReveil(11 * 3600000 + 45 * 60000);
  expect(dates()).toEqual(["Yesterday at 09:22", "03/27/2026"]);
});

it("ne recalcule pas les jours au retour sur la même journée, y compris à minuit pile", () => {
  const { dates } = liste("2026-12-29T23:00:00Z", ["2026-12-29T22:59:59Z"]);
  expect(dates()).toEqual(["Hier à 23:59"]);
  const calcul = vi.spyOn(fuseaux, "muraleDe");
  try {
    window.dispatchEvent(new Event("pageshow"));
    expect(dates()).toEqual(["Hier à 23:59"]);
    expect(calcul).not.toHaveBeenCalled();
    prochainReveil(86400000);
    expect(dates()).toEqual(["29/12/2026"]);
    expect(calcul).toHaveBeenCalled();
  } finally {
    calcul.mockRestore();
  }
});

it("rattrape les jours manqués au réveil de l’onglet et une correction d’horloge", () => {
  const { dates } = liste("2026-12-29T10:00:00Z", ["2026-12-29T07:00:00Z"]);
  const revenir = (date: string) => {
    vi.setSystemTime(new Date(date));
    document.dispatchEvent(new Event("visibilitychange"));
  };
  expect(dates()).toEqual(["08:00"]);
  revenir("2027-01-05T10:00:00Z");
  expect(dates()).toEqual(["29/12/2026"]);
  revenir("2026-12-30T10:00:00Z");
  expect(dates()).toEqual(["Hier à 08:00"]);
  expect(vi.getTimerCount()).toBe(1);
});
