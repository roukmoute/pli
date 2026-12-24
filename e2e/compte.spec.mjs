import { expect } from "@playwright/test";
import { connecter } from "../bench/navigateur.mjs";
import { debordements } from "../bench/mobile.mjs";
import { alice, secret, test } from "./banc.mjs";

test("le retour du menu et du compte suit l’historique, même sur téléphone", async ({ page, banc }) => {
  await connecter(page, banc.base, alice, secret);
  const barre = page.getByRole("banner");
  const retour = barre.getByRole("button", { name: /^Retour/ });
  await expect(retour).toHaveCount(0);
  for (const nom of ["Flux", "Répondre plus tard"]) {
    await page.getByRole("button", { name: "Menu", exact: true }).click();
    const menu = page.getByRole("dialog", { name: "Menu" });
    await menu.getByRole("link", { name: nom, exact: true }).click();
    await expect(page.getByRole("heading", { name: nom, level: 1 })).toBeVisible();
  }
  await barre.locator('a[href="/compte"]').click();
  await expect(retour).toHaveAccessibleName("Retour · Répondre plus tard");
  await page.reload();
  await expect(retour).toHaveAccessibleName("Retour · Répondre plus tard");
  const loupe = barre.getByRole("button", { name: "Rechercher", exact: true });
  const champ = barre.getByRole("searchbox");
  for (const width of [1253, 880, 768, 641, 480, 390, 320]) {
    await page.setViewportSize({ width, height: 760 });
    const ancre = await loupe.boundingBox();
    await loupe.click();
    await expect(champ).toBeFocused();
    const bouton = await retour.boundingBox();
    const saisie = await champ.boundingBox();
    expect(saisie.x).toBeCloseTo(ancre.x, 0);
    expect(bouton.x + bouton.width).toBeLessThanOrEqual(saisie.x);
    expect(saisie.width).toBeGreaterThan(200);
    await champ.press("Escape");
  }
  await retour.click();
  await expect(retour).toHaveAccessibleName("Retour · Flux");
  await page.goBack();
  await expect(retour).toHaveAccessibleName("Retour · Réception");
  await page.goForward();
  await expect(retour).toHaveAccessibleName("Retour · Flux");
  await retour.click();
  await expect(retour).toHaveAccessibleName("Retour · Réception");
  await retour.click();
  await expect(page.getByRole("heading", { name: "Réception", level: 1 })).toBeVisible();
  await expect(retour).toHaveCount(0);
});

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
    // Pour Alice, le bloc d’invitation chargé à la demande décale les rubriques.
    await page.getByRole("button", { name: "Inviter une personne" }).waitFor();
    expect(await debordements(page)).toEqual([]);
    const rubriques = page.getByRole("navigation", { name: "Rubriques" }).getByRole("link");
    await expect(rubriques).toHaveCount(5);
    await expect(rubriques.locator("svg")).toHaveCount(5);
    const boite = page.getByRole("button", { name: alice, exact: true });
    await expect(boite).toHaveAttribute("aria-current", "true");
    const ligne = await boite.boundingBox();
    const sortie = page.getByRole("button", { name: "Se déconnecter", exact: true });
    const bas = await sortie.boundingBox();
    const premier = await rubriques.first().boundingBox();
    const dernier = await rubriques.last().boundingBox();
    expect(ligne.y + ligne.height).toBeLessThan(premier.y);
    expect(dernier.y + dernier.height).toBeLessThan(bas.y);
    for (const cadre of [ligne, premier, bas]) {
      expect(cadre.x + cadre.width / 2).toBeCloseTo(largeur / 2, 0);
      expect(cadre.width).toBeCloseTo(ligne.width, 0);
      expect(cadre.height).toBeGreaterThanOrEqual(44);
    }
    if (largeur === 390) {
      await page.setViewportSize({ width: 320, height: 500 });
      await expect.poll(() => page.locator("main").evaluate((el) => el.clientHeight)).toBeLessThan(500);
      await page.locator("main").evaluate((el) => { el.scrollTop = el.scrollHeight; });
      const fin = await sortie.boundingBox();
      const menu = await page.getByRole("button", { name: "Menu", exact: true }).boundingBox();
      expect(menu.y + menu.height).toBeLessThanOrEqual(fin.y);
      expect(fin.y + fin.height).toBeLessThanOrEqual(500);
      expect(await debordements(page)).toEqual([]);
    }
    // Au clavier, une rubrique s’ouvre par Entrée.
    await rubriques.filter({ hasText: "Règles" }).focus();
    await page.keyboard.press("Enter");
    await page.getByRole("heading", { name: "Règles", level: 1 }).waitFor();
    // Le retour du navigateur rend la page de compte, puis son bouton Retour la Réception.
    await page.goBack();
    await page.getByRole("button", { name: "Retour · Réception", exact: true }).click();
    await page.getByRole("heading", { name: "Réception", level: 1 }).waitFor();
    await page.close();
  });
}
