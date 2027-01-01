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
    const rangee = page.locator("main [data-section] li:has([data-fil])").first();
    const lettre = page.locator("main [data-section] [data-lettre=recyclage]");
    await lettre.waitFor();
    await rangee.locator("[data-fil]").waitFor();
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise((suite) => requestAnimationFrame(() => requestAnimationFrame(suite)));
    });
    await expect.poll(async () => (await rangee.locator("[data-fil]").boundingBox()).height)
      .toBeGreaterThanOrEqual(76);
    expect((await lettre.boundingBox()).height).toBeGreaterThanOrEqual(76);
    expect((await lettre.locator("[role=img]").first().boundingBox()).width).toBeGreaterThanOrEqual(48);
    // L’avatar et l’icône de coche partagent le même sélecteur de fil.
    const avatar = await rangee.locator("label span[role=img]").boundingBox();
    expect(avatar.width).toBeGreaterThanOrEqual(48);
    await rangee.getByRole("checkbox").hover();
    const rond = rangee.locator("label span:has(> svg)");
    await expect(rond).toBeVisible();
    expect(await rond.boundingBox()).toEqual(avatar);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    ).toBe(true);
    await page.close();
  });
}
