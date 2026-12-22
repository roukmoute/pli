import { expect } from "@playwright/test";
import { debordements } from "../bench/mobile.mjs";
import { connecter } from "../bench/navigateur.mjs";
import { alice, secret, test } from "./banc.mjs";

test("une lettre longue occupe la largeur de la Réception et laisse la barre accessible", async ({
  page, banc,
}) => {
  // Conserver le vrai fil du banc, avec un corps assez long pour dépasser la fenêtre.
  await page.route("**/api/v1/messages/*", async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    json.contenu.html = "<p>Les nouvelles de la bibliothèque.</p>".repeat(30);
    await route.fulfill({ response, json });
  });
  await connecter(page, banc.base, alice, secret);
  await page.locator("main [data-fil]").first().click();
  const retour = page.getByRole("button", { name: "Retour · Réception", exact: true });
  const menu = page.getByRole("button", { name: "Menu", exact: true });
  const corps = page.frameLocator("main iframe").locator("body");
  await expect(corps.locator("p")).toHaveCount(30);
  await page.evaluate(() => document.fonts.ready);
  for (const [width, height] of [[1052, 983], [1235, 1009], [390, 844], [320, 760], [195, 422]]) {
    await page.setViewportSize({ width, height });
    const carte = await page.locator("main article").first().boundingBox();
    const cadre = await page.locator("main iframe").boundingBox();
    expect(await debordements(page)).toEqual([]);
    expect(carte.width).toBeGreaterThan(Math.min(width * 0.9, 1070));
    expect(cadre.width).toBeGreaterThan(carte.width * 0.8);
    expect(cadre.height).toBeGreaterThan(height / 2);
    const taille = await corps.evaluate((e) => parseFloat(getComputedStyle(e).fontSize));
    expect(taille).toBeGreaterThanOrEqual(width > 1000 ? 18 : 17);
    if (width > 1000) {
      expect(carte.y).toBeLessThan(230);
      expect(await page.locator("main h1").evaluate((h) => getComputedStyle(h).textAlign)).toBe("center");
    }
    for (const bouton of [retour, menu]) {
      const boite = await bouton.boundingBox();
      expect(boite.y + boite.height).toBeLessThanOrEqual(60);
    }
  }
  await retour.click();
  await expect(page.locator("main [data-fil]").first()).toBeVisible();
  await expect(retour).toHaveCount(0);
});

// Les cinq actions tiennent sous la lettre même juste avant le passage au format mobile.
for (const [largeur, hauteur] of [
  [1440, 900],
  [664, 820],
  [390, 844],
  [320, 760],
]) {
  test(`en ${largeur} × ${hauteur}, la barre sous la lettre tient sur une ligne`, async ({
    browser,
    banc,
  }) => {
    const page = await browser.newPage({ viewport: { width: largeur, height: hauteur } });
    await connecter(page, banc.base, alice, secret);
    await page.locator("main [data-fil]").first().click();
    const plus = page.getByRole("button", { name: "Plus", exact: true });
    await plus.waitFor();
    await expect(page.frameLocator("iframe").locator("body")).not.toBeEmpty();
    await page.evaluate(() => document.fonts.ready);
    const barre = plus.locator("..");
    const boutons = barre.locator(":scope > button");
    await expect(boutons).toHaveCount(5);
    expect(await boutons.allInnerTexts()).toEqual([
      "Répondre",
      "Plus tard",
      "De côté",
      "Archiver",
      "Plus",
    ]);
    // Mesurer toute la rangée sur le même rendu, même si l’état du réseau change.
    const lettre = await page.locator("main article").last().boundingBox();
    const positions = await boutons.evaluateAll((elements) =>
      elements.map((b) => {
        const { x, y, width, height } = b.getBoundingClientRect();
        return { x, y, width, height, deborde: b.scrollWidth > b.clientWidth };
      }),
    );
    const dernier = positions.at(-1);
    const centre = (positions[0].x + dernier.x + dernier.width) / 2;
    expect(Math.abs(centre - (lettre.x + lettre.width / 2))).toBeLessThan(1);
    for (const [i, boite] of positions.entries()) {
      expect(boite.y).toBe(positions[0].y);
      expect(boite.width).toBeGreaterThanOrEqual(44);
      expect(boite.height).toBeGreaterThanOrEqual(44);
      expect(boite.deborde).toBe(false);
      await expect(boutons.nth(i).locator("svg")).toBeVisible();
    }
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    ).toBe(true);
    // Ouvrir le menu au clic garde le fil en place, même en bas de l’écran.
    await plus.scrollIntoViewIfNeeded();
    const defilement = () => page.locator("main").evaluate((zone) => zone.scrollTop);
    const avant = await defilement();
    const menu = page.getByRole("group", { name: "Plus" });
    await plus.click();
    await expect(menu).toBeInViewport({ ratio: 0.99 });
    expect(await defilement()).toBe(avant);
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    // M ouvre le menu sur sa première commande ; Échap le referme et rend le focus à Plus.
    await page.locator("main h1").click();
    await page.keyboard.press("m");
    await expect(page.getByRole("button", { name: "Répondre à tous" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(plus).toBeFocused();
    await page.close();
  });
}
