import { expect } from "@playwright/test";
import {
  debordements,
  FORMATS,
  parcourirAuDoigt,
  petitesCibles,
  zoomer,
} from "../bench/mobile.mjs";
import { connecter } from "../bench/navigateur.mjs";
import { alice, secret, test } from "./banc.mjs";

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

// Écrans relevés à chaque format : la liste, un fil ouvert et une rédaction.
const ECRANS = [
  ["réception", async (page, base) => {
    await page.goto(new URL("/reception", base).href);
    await page.locator("[data-fil]").first().waitFor();
  }],
  ["fil", async (page) => {
    await page.locator("[data-fil]").first().click();
    await page.getByRole("button", { name: /Retour/ }).waitFor();
  }],
  ["rédaction", async (page, base) => {
    await page.goto(new URL("/ecrire", base).href);
    await page.getByLabel("À", { exact: true }).waitFor();
  }],
];

test("Alice lit, répond et revient au doigt sur téléphone, chaque écran dans sa largeur", async ({ page, banc }) => {
  await connecter(page, banc.base, alice, secret);
  await expect(page.locator("[data-fil]").nth(2)).toBeVisible();
  expect(await parcourirAuDoigt(page)).toEqual({
    menu_bas: 1,
    reception: 1,
    fil: 1,
    editeur: 1,
    clavier: 1,
    retour: 1,
    historique: 1,
  });
  for (const format of FORMATS) {
    for (const zoom of [1, 2]) {
      await page.setViewportSize(zoomer(format, zoom));
      for (const [ecran, ouvrir] of ECRANS) {
        await ouvrir(page, banc.base);
        const lieu = `${format.width} × ${format.height} à ${zoom * 100} %, ${ecran}`;
        expect(await debordements(page), lieu).toEqual([]);
        if (format.tactile && zoom === 1)
          expect(await petitesCibles(page), lieu).toEqual([]);
      }
    }
  }
});
