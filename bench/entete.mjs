// Sonde d’acceptation de la carte « Alléger l’en-tête de la Réception » : en bureau comme
// sur téléphone, la première lettre de la Réception paraît dans le premier tiers de l’écran.
// Tant qu’elle n’est pas lue, la lettre d’accueil du recyclage précède les fils.
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const navigateur = await ouvrirNavigateur();
try {
  let tailles = 0;
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ]) {
    const page = await navigateur.newPage({ viewport: { width, height } });
    page.setDefaultTimeout(15000);
    await connecter(page, base, "alice@recette.test", "alice-test");
    const premier = page.locator("main :is([data-fil], [data-lettre])").first();
    await premier.waitFor();
    const { y } = await premier.boundingBox();
    if (y < height / 3) tailles += 1;
    await page.close();
  }
  console.log(JSON.stringify({ tailles }));
} finally {
  await navigateur.close();
}
