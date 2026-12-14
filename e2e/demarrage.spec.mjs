import { expect } from "@playwright/test";
import { test } from "./banc.mjs";

// Tous les modules sauf l’entrée : leur échec laissait la page blanche, comme quand Chromium
// abandonne les requêtes en vol au changement de réseau (net::ERR_NETWORK_CHANGED).
const MODULES = /\/assets\/(?!index-)[^/]+\.js$/;

test("Pli se relance quand un module manque au chargement, puis montre la connexion", async ({ page, banc }) => {
  const coupes = [];
  await page.route(MODULES, (route) => {
    if (coupes.length >= 2) return route.continue();
    coupes.push(route.request().url());
    return route.abort("connectionreset");
  });
  await page.goto(new URL("/reception", banc.base).href);
  await expect(page.getByLabel("Adresse de messagerie")).toBeVisible();
  expect(coupes).toHaveLength(2);
});

test("Pli dit qu’il n’a pas pu se charger après trois relances, et repart au clic", async ({ page, banc }) => {
  await page.route(MODULES, (route) => route.abort("connectionreset"));
  await page.goto(new URL("/reception", banc.base).href);
  await expect(page.getByRole("alert")).toHaveText(
    "Pli n’a pas pu se charger. Vérifiez la connexion, puis rechargez la page.",
  );
  await page.unroute(MODULES);
  await page.getByRole("button", { name: "Recharger" }).click();
  await expect(page.getByLabel("Adresse de messagerie")).toBeVisible();
});
