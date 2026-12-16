import { expect } from "@playwright/test";
import { connecter } from "../bench/navigateur.mjs";
import { alice, secret, test } from "./banc.mjs";

// Comme chez HEY, la barre d’actions de la sélection apparaît à la première coche et reste
// en haut de l’écran pendant le défilement ; sur téléphone, elle ne masque pas la liste.
for (const [largeur, hauteur] of [
  [1440, 900],
  [390, 844],
]) {
  test(`en ${largeur} × ${hauteur}, la barre de la sélection reste à portée pendant le défilement`, async ({
    browser,
    banc,
  }) => {
    const page = await browser.newPage({ viewport: { width: largeur, height: hauteur } });
    await connecter(page, banc.base, alice, secret);
    const barre = page.getByRole("toolbar", { name: "Actions sur la sélection" });
    await page.locator("main [data-fil]").first().waitFor();
    await expect(barre).toHaveCount(0);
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
    await page.keyboard.press("Escape");
    await expect(barre).toHaveCount(0);
    await page.close();
  });
}
