import { expect } from "@playwright/test";
import { connecter } from "../bench/navigateur.mjs";
import { alice, secret, test } from "./banc.mjs";

// Sous la lettre, une barre compacte, comme celle de HEY : en bureau elle tient sur une
// ligne, sur téléphone elle défile sans élargir la page ; M ouvre Plus, Échap le referme.
for (const [largeur, hauteur] of [
  [1440, 900],
  [390, 844],
]) {
  test(`en ${largeur} × ${hauteur}, la barre sous la lettre tient sur une ligne`, async ({
    browser,
    banc,
  }) => {
    const page = await browser.newPage({ viewport: { width: largeur, height: hauteur } });
    await connecter(page, banc.base, alice, secret);
    await page.locator("main [data-fil]").first().click();
    const repondre = page.getByRole("button", { name: "Répondre", exact: true });
    await repondre.waitFor();
    const plus = page.getByRole("button", { name: "Plus", exact: true });
    // Les commandes principales s’alignent sur une seule ligne.
    const [a, b] = [await repondre.boundingBox(), await plus.boundingBox()];
    expect(Math.abs(a.y - b.y)).toBeLessThan(4);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    ).toBe(true);
    // M ouvre le menu sur sa première commande ; Échap le referme et rend le focus à Plus.
    await page.locator("main h1").click();
    await page.keyboard.press("m");
    await expect(page.getByRole("button", { name: "Répondre à tous" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("group", { name: "Plus" })).toHaveCount(0);
    await expect(plus).toBeFocused();
    await page.close();
  });
}
