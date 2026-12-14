import { render } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { expect, it } from "vitest";
import { creerAnnonces, ZoneAnnonces } from "./Annonces";

function banc() {
  const suites: (() => void)[] = [];
  const annonces = creerAnnonces((suite) => suites.push(suite));
  const vue = render(() => <ZoneAnnonces annonces={annonces} />);
  const zone = vue.container.querySelector("[data-annonces]") as HTMLElement;
  return { annonces, zone, suites };
}

it("fait entendre chaque message dans une zone polie, invisible et lue d’un bloc", () => {
  const { annonces, zone, suites } = banc();
  expect(zone.getAttribute("aria-live")).toBe("polite");
  expect(zone.getAttribute("aria-atomic")).toBe("true");
  annonces.annoncer("1 fil archivé");
  flush();
  expect(zone.textContent).toBe("");
  suites.shift()?.();
  flush();
  expect(zone.textContent).toBe("1 fil archivé");
});

it("vide la zone avant de répéter un message, et ne garde que le dernier", () => {
  const { annonces, zone, suites } = banc();
  annonces.annoncer("1 fil archivé");
  suites.shift()?.();
  annonces.annoncer("1 fil archivé");
  flush();
  expect(zone.textContent).toBe("");
  annonces.annoncer("2 fils archivés");
  const [premiere, seconde] = suites.splice(0);
  premiere();
  flush();
  expect(zone.textContent).toBe("");
  seconde();
  flush();
  expect(zone.textContent).toBe("2 fils archivés");
});
