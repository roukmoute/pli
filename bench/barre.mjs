// La marque reste au centre, même sur un écran plus large que la barre.
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const adresse = "alice@recette.test";
const navigateur = await ouvrirNavigateur();
try {
  let resserrees = 0;
  let adresses = 0;
  for (const width of [2560, 1440]) {
    const page = await navigateur.newPage({ viewport: { width, height: 900 } });
    page.setDefaultTimeout(15000);
    await connecter(page, base, adresse, "alice-test");
    await page.evaluate(() => document.fonts.ready);
    const marge = (width - 79 * 16) / 2;
    const recherche = await page.getByRole("button", { name: "Rechercher", exact: true }).boundingBox();
    const compte = page.locator('header a[href="/compte"]').first();
    const avatar = await compte.boundingBox();
    const clavier = await page.getByRole("button", { name: "Raccourcis clavier", exact: true }).boundingBox();
    const menu = await page.getByRole("button", { name: "Menu", exact: true }).boundingBox();
    const centre = (clavier.x + menu.x + menu.width) / 2;
    if (Math.abs(recherche.x - marge) <= 1 &&
        Math.abs(avatar.x + avatar.width - (width - marge)) <= 1 &&
        Math.abs(centre - width / 2) <= 1) resserrees += 1;
    // L’adresse se lit au lecteur d’écran, sans prendre de place à l’écran.
    const nom = await compte.evaluate((el) => el.textContent.trim());
    if (nom === adresse && avatar.width >= 80) adresses += 1;
    await page.close();
  }
  console.log(JSON.stringify({ resserrees, adresses }));
} finally {
  await navigateur.close();
}
