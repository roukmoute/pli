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

test("la recherche se déplie à la loupe sans déplacer la Réception ni la lettre", async ({
  page, banc,
}) => {
  await connecter(page, banc.base, alice, secret);
  const loupe = page.getByRole("button", { name: "Rechercher", exact: true });
  const champ = page.getByRole("searchbox");
  const liste = page.getByRole("list", { name: "Résultats" });
  const premier = page.locator("main [data-fil]").first();
  await expect(premier).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  for (const lecture of [false, true]) {
    if (lecture) {
      await premier.click();
      await expect(page.locator("main iframe").first()).toBeVisible();
    }
    for (const width of [3440, 1440, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 750 });
      // Laisser le navigateur réancrer la liste après le changement de largeur.
      await page.evaluate(() => new Promise((fin) => {
        requestAnimationFrame(() => requestAnimationFrame(fin));
      }));
      const titre = page.locator("main h1");
      const avant = await titre.boundingBox();
      const ancre = await loupe.boundingBox();
      await loupe.click();
      await expect(champ).toBeFocused();
      const saisie = await champ.boundingBox();
      expect(saisie.x).toBeCloseTo(ancre.x, 0);
      expect(saisie.y).toBeCloseTo(ancre.y, 0);
      await champ.fill("salle");
      await expect(liste).toBeVisible();
      const panneau = await liste.locator("..").boundingBox();
      if (!lecture || width >= 864) expect(panneau.x).toBeCloseTo(ancre.x, 0);
      expect(panneau.x).toBeGreaterThanOrEqual(0);
      expect(panneau.x + panneau.width).toBeLessThanOrEqual(width);
      expect(panneau.y).toBeGreaterThanOrEqual(saisie.y + saisie.height);
      expect(panneau.y - saisie.y - saisie.height).toBeLessThan(16);
      expect(await titre.boundingBox()).toEqual(avant);
      await champ.press("Escape");
      await expect(loupe).toBeFocused();
      await expect(liste).toHaveCount(0);
      expect(await titre.boundingBox()).toEqual(avant);
    }
  }
});
