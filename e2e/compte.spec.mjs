import { expect } from "@playwright/test";
import { connecter } from "../bench/navigateur.mjs";
import { debordements } from "../bench/mobile.mjs";
import { alice, secret, test } from "./banc.mjs";

// Comme chez HEY, l’avatar mène à une page « Comptes et réglages », centrée, lisible sur
// téléphone ; ses rubriques s’ouvrent au clavier et Retour ramène à la page quittée.
for (const [largeur, hauteur] of [
  [1440, 900],
  [390, 844],
]) {
  test(`en ${largeur} × ${hauteur}, l’avatar ouvre la page de compte`, async ({
    browser,
    banc,
  }) => {
    const page = await browser.newPage({ viewport: { width: largeur, height: hauteur } });
    await connecter(page, banc.base, alice, secret);
    await page.locator("main [data-fil]").first().waitFor();
    await page.locator('header a[href="/compte"]').click();
    await page.getByRole("heading", { name: "Comptes et réglages", level: 1 }).waitFor();
    // Rechargée, la page de compte se rouvre à son adresse.
    await page.reload();
    await page.getByRole("heading", { name: "Comptes et réglages", level: 1 }).waitFor();
    expect(await debordements(page)).toEqual([]);
    const rubriques = page.getByRole("navigation", { name: "Rubriques" }).getByRole("link");
    await expect(rubriques).toHaveCount(4);
    await expect(rubriques.locator("svg")).toHaveCount(4);
    await page.getByRole("button", { name: alice }).waitFor();
    // Au clavier, une rubrique s’ouvre par Entrée.
    await rubriques.filter({ hasText: "Règles" }).focus();
    await page.keyboard.press("Enter");
    await page.getByRole("heading", { name: "Règles", level: 1 }).waitFor();
    // Le retour du navigateur rend la page de compte, puis son bouton Retour la Réception.
    await page.goBack();
    await page.getByRole("button", { name: "Retour", exact: true }).click();
    await page.getByRole("heading", { name: "Réception", level: 1 }).waitFor();
    await page.close();
  });
}
