// Sonde d’acceptation de la carte « Trouver toutes les lettres qui contiennent le mot
// cherché » : sur une boîte jamais lue, la page de résultats trouve le mot dans l’objet et
// dans l’extrait par l’index, puis loin dans le texte en poursuivant d’office en ligne.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const adresse = execFileSync(
  "python3",
  ["-B", fileURLToPath(new URL("./recherche-complete.py", import.meta.url))],
  { encoding: "utf8" },
).trim();

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(15000);
  await connecter(page, base, adresse, adresse);
  await page.locator("main [data-fil]").nth(3).waitFor();
  // L’index seul trouve le mot dans l’objet et dans l’extrait.
  const locale = await page.request.get(
    new URL("/api/v1/search?requete=tondeuse&perimetre=reception", base).href,
  );
  const index = (await locale.json()).resultats.length;
  // La page complète d’office par la messagerie, qui trouve le mot loin dans le texte.
  await page.goto(new URL("/recherche?requete=tondeuse&perimetre=reception", base).href);
  await page.getByText("Résultats complétés par la messagerie.", { exact: true }).waitFor();
  const trouvees = await page.locator("[data-resultat]").count();
  console.log(JSON.stringify({ index, trouvees }));
} finally {
  await navigateur.close();
}
