import { expect } from "@playwright/test";
import { connecter } from "../bench/navigateur.mjs";
import { alice, secret, test } from "./banc.mjs";

// Comme celle de HEY, la barre du haut suit la largeur du contenu, 64 rem au plus : sur un
// grand écran, la recherche et le compte ne partent plus aux bords.
for (const largeur of [2560, 1440]) {
  test(`en ${largeur} px, la barre du haut garde ses commandes près du contenu`, async ({
    browser,
    banc,
  }) => {
    const page = await browser.newPage({ viewport: { width: largeur, height: 900 } });
    await connecter(page, banc.base, alice, secret);
    const marge = (largeur - 64 * 16) / 2;
    const recherche = await page.getByRole("button", { name: "Rechercher", exact: true }).boundingBox();
    const compte = page.locator('header a[href="/compte"]').first();
    const avatar = await compte.boundingBox();
    expect(recherche.x).toBeGreaterThanOrEqual(marge - 1);
    expect(avatar.x + avatar.width).toBeLessThanOrEqual(largeur - marge + 1);
    // Seul l’avatar se voit ; l’adresse nomme toujours le menu du compte.
    expect(avatar.width).toBeLessThan(80);
    await expect(compte).toHaveAccessibleName(alice);
    await page.close();
  });
}

test("sur téléphone, la barre du haut tient dans l’écran et nomme le menu du compte", async ({
  browser,
  banc,
}) => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await connecter(page, banc.base, alice, secret);
  await expect(page.locator('header a[href="/compte"]').first()).toHaveAccessibleName(alice);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.close();
});
