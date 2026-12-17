import { expect } from "@playwright/test";
import { connecter } from "../bench/navigateur.mjs";
import { alice, secret, test } from "./banc.mjs";

// L’en-tête de la liste ne prend plus le premier écran : le courrier se voit dès l’ouverture.
// Tant qu’elle n’est pas lue, la lettre d’accueil du recyclage précède les fils.
for (const [largeur, hauteur] of [
  [1440, 900],
  [390, 844],
]) {
  test(`en ${largeur} × ${hauteur}, la Réception montre sa première lettre dans le premier tiers de l’écran`, async ({
    browser,
    banc,
  }) => {
    const page = await browser.newPage({ viewport: { width: largeur, height: hauteur } });
    await connecter(page, banc.base, alice, secret);
    const premier = page.locator("main :is([data-fil], [data-lettre])").first();
    await premier.waitFor();
    const { y } = await premier.boundingBox();
    expect(y).toBeLessThan(hauteur / 3);
    await page.close();
  });
}
