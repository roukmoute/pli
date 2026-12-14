import { flush } from "solid-js";
import { afterEach, expect, it } from "vitest";
import { affichage, choisirAffichage, formateur } from "./dates";
import { choisirLangue } from "./index";

const instant = Date.UTC(2025, 0, 1, 15, 5);

afterEach(() => {
  choisirLangue("fr");
  choisirAffichage({ format: "24h" });
  flush();
});

it("écrit les dates dans la langue, le fuseau et l’écriture des heures choisis", () => {
  expect(affichage()).toEqual({ format: "24h" });
  const moment = formateur({ dateStyle: "medium", timeStyle: "short" });
  const jour = formateur({ day: "numeric", month: "short", year: "numeric" });
  // Sans fuseau choisi, celui de l’appareil : l’heure locale de l’instant, en 24 h, quel
  // que soit le fuseau des tests (UTC, Etc/GMT+12 ou Pacific/Kiritimati).
  const local = new Date(instant);
  const deux = (n: number) => String(n).padStart(2, "0");
  expect(moment().format(instant)).toBe(
    `${local.getDate()} janv. 2025, ${deux(local.getHours())}:${deux(local.getMinutes())}`,
  );
  choisirAffichage({ fuseau: "Asia/Tokyo", format: "12h" });
  flush();
  expect(moment().format(instant)).toMatch(/^2 janv\. 2025, 12:05\sAM$/);
  expect(jour().format(instant)).toBe("2 janv. 2025");
  choisirLangue("en");
  flush();
  expect(moment().format(instant)).toMatch(/^Jan 2, 2025, 12:05\sAM$/);
  expect(jour().format(instant)).toBe("Jan 2, 2025");
});

it("réutilise le formateur d’une même combinaison, et en bâtit un pour une autre", () => {
  const moment = formateur({ dateStyle: "medium", timeStyle: "short" });
  const premier = moment();
  expect(moment()).toBe(premier);
  choisirAffichage({ format: "12h" });
  flush();
  expect(moment()).not.toBe(premier);
  // Sans heure, l’écriture des heures ne change pas le formateur.
  const jour = formateur({ dateStyle: "long" });
  const avant = jour();
  choisirAffichage({ format: "24h" });
  flush();
  expect(jour()).toBe(avant);
});

it("garde le fuseau qu’impose l’appelant, comme l’échéance d’un envoi", () => {
  choisirAffichage({ fuseau: "Asia/Tokyo", format: "24h" });
  flush();
  const a_new_york = formateur({
    timeStyle: "short",
    timeZone: "America/New_York",
  });
  expect(a_new_york().format(instant)).toBe("10:05");
  expect(
    formateur({ hour: "2-digit", minute: "2-digit" })().format(instant),
  ).toBe("00:05");
});
