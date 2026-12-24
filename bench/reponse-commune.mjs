import { connecter, ouvrirNavigateur } from "./navigateur.mjs";
import { banc, empiler, repondreEnsemble } from "./suite.mjs";

const base = process.argv[2];
const { adresse, lettres } = banc("preparer", "lea", "noa", "bob");
const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({
    viewport: { width: 1280, height: 900 },
  });
  page.setDefaultTimeout(12000);
  await connecter(page, base, adresse, adresse);
  await empiler(page);
  await page.goto(new URL("/repondre-plus-tard", base).href);
  console.log(JSON.stringify(await repondreEnsemble(page, lettres)));
} finally {
  await navigateur.close();
}
