// Sonde d’acceptation de la carte « Agrandir les lignes des listes de fils » : en bureau
// comme sur téléphone, la première ligne de la Réception mesure au moins 76 px, son
// avatar au moins 48 px, et la page ne déborde pas en largeur.
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const navigateur = await ouvrirNavigateur();
try {
  let amples = 0;
  let aujourdhui = 0;
  let hier = 0;
  let anciennes = 0;
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ]) {
    const page = await navigateur.newPage({ viewport: { width, height }, timezoneId: "Europe/Paris" });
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
    const avatar = await rangee.locator("label span[role=img]").boundingBox();
    const contenue = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
    const accueil = await lettre.boundingBox();
    const sceau = await lettre.locator("[role=img]").first().boundingBox();
    if (ligne.height >= 76 && avatar.width >= 48 && accueil.height >= 76 && sceau.width >= 48 && contenue)
      amples += 1;

    // « Premier contact » est arrivé le 6 janvier à 09:01 UTC sur le banc.
    const date = page.locator("main [data-fil]", { hasText: "Premier contact" }).locator("time");
    await date.waitFor();
    async function lireLe(jour) {
      await page.clock.setFixedTime(new Date(Date.UTC(2025, 0, jour, 12)));
      await page.evaluate(() => {
        document.dispatchEvent(new Event("visibilitychange"));
        return new Promise((suite) => requestAnimationFrame(suite));
      });
      return date.innerText();
    }
    if ((await lireLe(6)) === "10:01") aujourdhui += 1;
    if ((await lireLe(7)) === "Hier à 10:01") hier += 1;
    if ((await lireLe(8)) === "06/01/2025") anciennes += 1;
    await page.close();
  }
  console.log(JSON.stringify({ amples, aujourdhui, hier, anciennes }));
} finally {
  await navigateur.close();
}
