// Sonde d’acceptation de la carte « Agrandir les lignes des listes de fils » : en bureau
// comme sur téléphone, la première ligne de la Réception mesure au moins 76 px, son
// avatar au moins 48 px, et la page ne déborde pas en largeur.
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const navigateur = await ouvrirNavigateur();
try {
  let amples = 0;
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ]) {
    const page = await navigateur.newPage({ viewport: { width, height } });
    page.setDefaultTimeout(15000);
    await connecter(page, base, "alice@recette.test", "alice-test");
    const rangee = page.locator("main [data-section] li:has([data-fil])").first();
    const lettre = page.locator("main [data-section] [data-lettre=recyclage]");
    await lettre.waitFor();
    await rangee.locator("[data-fil]").waitFor();
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise((suite) => requestAnimationFrame(() => requestAnimationFrame(suite)));
    });
    const ligne = await rangee.locator("[data-fil]").boundingBox();
    const avatar = await rangee.locator("label [role=img]").boundingBox();
    const contenue = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
    const accueil = await lettre.boundingBox();
    const sceau = await lettre.locator("[role=img]").first().boundingBox();
    if (ligne.height >= 76 && avatar.width >= 48 && accueil.height >= 76 && sceau.width >= 48 && contenue)
      amples += 1;
    await page.close();
  }
  console.log(JSON.stringify({ amples }));
} finally {
  await navigateur.close();
}
