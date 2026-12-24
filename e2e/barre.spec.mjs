import { expect } from "@playwright/test";
import { connecter } from "../bench/navigateur.mjs";
import { alice, secret, test } from "./banc.mjs";

const bouton = (page, name) => page.getByRole("button", { name, exact: true });

for (const largeur of [2560, 1440, 1257]) {
  test(`en ${largeur} px, Pli reste au centre entre la recherche et le compte`, async ({
    browser,
    banc,
  }) => {
    const page = await browser.newPage({ viewport: { width: largeur, height: 900 } });
    await connecter(page, banc.base, alice, secret);
    await page.evaluate(() => document.fonts.ready);
    const marge = Math.max(8, (largeur - 79 * 16) / 2);
    const recherche = await page.getByRole("button", { name: "Rechercher", exact: true }).boundingBox();
    const compte = page.locator('header a[href="/compte"]').first();
    const avatar = await compte.boundingBox();
    const clavier = await bouton(page, "Raccourcis clavier").boundingBox();
    const menu = await bouton(page, "Menu").boundingBox();
    expect(recherche.x).toBeCloseTo(marge, 0);
    expect(avatar.x + avatar.width).toBeCloseTo(largeur - marge, 0);
    expect((clavier.x + menu.x + menu.width) / 2).toBeCloseTo(largeur / 2, 0);
    expect(await compte.evaluate((el) => el.closest("header").offsetHeight)).toBeLessThanOrEqual(56);
    const titre = await page.locator("main h1").boundingBox();
    const ecrire = await page.getByRole("link", { name: "Écrire", exact: true }).boundingBox();
    expect(titre.x + titre.width / 2).toBeCloseTo(largeur / 2, 0);
    expect(ecrire.x).toBeGreaterThan(largeur / 2 + 150);
    expect(ecrire.y + ecrire.height).toBeLessThan(titre.y + titre.height / 2);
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
  const menu = await bouton(page, "Menu").boundingBox();
  const titre = await page.locator("main h1").boundingBox();
  expect(menu.x + menu.width / 2).toBeCloseTo(195, 0);
  expect(menu.y + menu.height).toBeLessThan(titre.y);
  expect(titre.x + titre.width / 2).toBeCloseTo(195, 0);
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

test("le clavier ouvre les raccourcis et le logo ouvre le menu", async ({ page, banc }) => {
  await connecter(page, banc.base, alice, secret);
  const clavier = bouton(page, "Raccourcis clavier");
  await clavier.click();
  const aide = page.getByRole("dialog", { name: "Raccourcis clavier" });
  await expect(aide).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(aide).toHaveCount(0);
  await expect(clavier).toBeFocused();
  const menu = bouton(page, "Menu");
  await menu.click();
  await expect(menu).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Escape");
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  await expect(menu).toBeFocused();
});

test("la réponse à la suite présente son titre entre deux traits sous la barre", async ({ page, banc }) => {
  await connecter(page, banc.base, alice, secret);
  await page.goto(new URL("/repondre-plus-tard/a-la-suite", banc.base).href);
  const titre = page.getByRole("heading", { name: "Répondre à la suite", level: 1 });
  await expect(titre).toBeVisible();
  await expect(page.getByText(/un par un, sans distraction/)).toBeVisible();
  await expect(bouton(page, "Retour · Réception")).toBeVisible();
  const zone = await titre.boundingBox();
  expect(zone.x + zone.width / 2).toBeCloseTo(page.viewportSize().width / 2, 0);
  expect(zone.y + zone.height / 2).toBeLessThan(120);
  const traits = await titre.evaluate((el) => ["::before", "::after"].map((pseudo) => {
    const style = getComputedStyle(el, pseudo);
    return style.height === "1px" && parseFloat(style.width) > 100;
  }));
  expect(traits).toEqual([true, true]);
});
