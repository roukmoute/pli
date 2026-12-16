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

// Largeur et hauteur d’un PNG, lues dans son en-tête IHDR.
const taillePng = (octets) => `${octets.readUInt32BE(16)}x${octets.readUInt32BE(20)}`;

test("Pli se repère dans l’onglet : la page déclare ses icônes et le serveur les sert", async ({ page, banc }) => {
  await page.goto(new URL("/reception", banc.base).href);
  await expect(page.getByLabel("Adresse de messagerie")).toBeVisible();
  const declares = await page.$$eval('link[rel~="icon"], link[rel="apple-touch-icon"], link[rel="manifest"]', (liens) =>
    liens.map((lien) => [lien.rel, lien.getAttribute("href"), lien.getAttribute("type")]),
  );
  expect(declares).toEqual([
    ["icon", "/favicon.ico", null],
    ["icon", "/icone.svg", "image/svg+xml"],
    ["apple-touch-icon", "/apple-touch-icon.png", null],
    ["manifest", "/manifest.webmanifest", null],
  ]);
  const lire = async (chemin, type) => {
    const reponse = await page.request.get(new URL(chemin, banc.base).href);
    expect(reponse.status(), chemin).toBe(200);
    expect(reponse.headers()["content-type"], chemin).toBe(type);
    return reponse;
  };
  await lire("/icone.svg", "image/svg+xml");
  await lire("/favicon.ico", "image/x-icon");
  expect(taillePng(await (await lire("/apple-touch-icon.png", "image/png")).body())).toBe("180x180");
  const manifeste = await (await lire("/manifest.webmanifest", "application/manifest+json")).json();
  expect(manifeste.short_name).toBe("Pli");
  for (const icone of manifeste.icons) {
    expect(taillePng(await (await lire(icone.src, icone.type)).body()), icone.src).toBe(icone.sizes);
  }
  expect(manifeste.icons.map((icone) => icone.sizes)).toEqual(["192x192", "512x512"]);
});
