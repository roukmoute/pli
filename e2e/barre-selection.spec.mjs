import { expect } from "@playwright/test";
import { connecter } from "../bench/navigateur.mjs";
import { alice, secret, test } from "./banc.mjs";

// La coche suivante doit rester sous le pointeur, y compris si le compteur change de largeur.
async function verifierSuperposition(page) {
  const fils = page.locator("main li:has([data-fil])");
  const cases = fils.locator("label");
  const barre = page.getByRole("toolbar", { name: "Actions sur la sélection" });
  const positions = () =>
    fils.evaluateAll((elements) =>
      elements.slice(0, 3).map((el) => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return [x, y, width, height];
      }),
    );
  await cases.nth(1).waitFor();
  await page.evaluate(() => document.fonts.ready);
  const avant = await positions();
  await expect(barre).toHaveCount(0);
  for (const rang of [0, 1, 0]) {
    await cases.nth(rang).click();
    await expect(barre).toBeVisible();
    expect(await positions()).toEqual(avant);
  }
  for (const bouton of await barre.getByRole("button").all()) {
    await expect(bouton).toBeInViewport({ ratio: 1 });
  }
  const boite = await barre.boundingBox();
  expect(boite.y + boite.height).toBeLessThanOrEqual(avant[0][1]);
  const plus = barre.getByRole("button", { name: "Plus", exact: true });
  if (await plus.count()) {
    await plus.click();
    await expect(barre.getByRole("button", { name: "Déplacer", exact: true })).toBeInViewport();
    expect(await positions()).toEqual(avant);
    await page.keyboard.press("Escape");
    await expect(plus).toBeFocused();
  }
  await barre.getByRole("button", { name: "Fermer la sélection" }).click();
  await expect(barre).toHaveCount(0);
  expect(await positions()).toEqual(avant);
}

for (const [largeur, hauteur] of [
  [1440, 900],
  [390, 844],
  [320, 760],
]) {
  test(`en ${largeur} × ${hauteur}, la barre de la sélection reste à portée pendant le défilement`, async ({
    browser,
    banc,
  }) => {
    const page = await browser.newPage({ viewport: { width: largeur, height: hauteur } });
    await connecter(page, banc.base, alice, secret);
    const barre = page.getByRole("toolbar", { name: "Actions sur la sélection" });
    await verifierSuperposition(page);
    await page.locator("main li:has([data-fil]) label").first().click();
    await expect(barre).toBeVisible();
    // Au bout de la liste, la barre est toujours dans l’écran, en haut.
    await page.locator("main").evaluate((zone) => zone.scrollTo(0, zone.scrollHeight));
    await page.locator("main [data-fil]").last().scrollIntoViewIfNeeded();
    const boite = await barre.boundingBox();
    expect(boite.y).toBeGreaterThanOrEqual(0);
    expect(boite.y + boite.height).toBeLessThan(hauteur / 3);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    ).toBe(true);
    // Échap la referme, avec la sélection.
    const dernier = page.locator("main [data-fil]").last();
    const avant = await dernier.boundingBox();
    await page.keyboard.press("Escape");
    await expect(barre).toHaveCount(0);
    expect(await dernier.boundingBox()).toEqual(avant);
    await page.close();
  });
}

test("en Réception réunie, la sélection laisse les fils en place avec le guide et la lettre de Pli", async ({ page, banc }) => {
  await connecter(page, banc.base, alice, secret);
  const ajout = await page.request.post(new URL("/api/v1/accounts", banc.base).href, {
    data: { address: "bob@recette.test", password: "bob-test" },
  });
  expect(ajout.ok()).toBe(true);
  await page.reload();
  await expect(page.getByText("2 boîtes réunies")).toBeVisible();
  await expect(page.locator("main [data-lettre=recyclage]")).toHaveCount(1);
  await expect(page.getByRole("link", { name: "Guide du tri" })).toBeVisible();
  for (const [width, height] of [[1081, 989], [892, 790], [390, 844], [320, 760]]) {
    await page.setViewportSize({ width, height });
    await verifierSuperposition(page);
  }
});
