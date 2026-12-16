import { expect } from "@playwright/test";
import { connecter } from "../bench/navigateur.mjs";
import { alice, secret, test } from "./banc.mjs";

// Des lignes amples, comme celles de HEY : un avatar et un texte plus grands, en bureau
// comme sur téléphone, sans débordement.
for (const [largeur, hauteur] of [
  [1440, 900],
  [390, 844],
]) {
  test(`en ${largeur} × ${hauteur}, chaque ligne de fil est ample et tient dans l’écran`, async ({
    browser,
    banc,
  }) => {
    const page = await browser.newPage({ viewport: { width: largeur, height: hauteur } });
    await connecter(page, banc.base, alice, secret);
    const rangee = page.locator("main [data-section] li").first();
    await rangee.locator("[data-fil]").waitFor();
    expect((await rangee.locator("[data-fil]").boundingBox()).height).toBeGreaterThanOrEqual(76);
    // L’avatar, masqué au lecteur d’écran, vit dans la case de sélection de la ligne.
    expect((await rangee.locator("label [role=img]").boundingBox()).width).toBeGreaterThanOrEqual(48);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    ).toBe(true);
    await page.close();
  });
}
