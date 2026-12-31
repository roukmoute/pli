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
  await page.locator("[data-resultat]", { hasText: "Compte rendu" }).locator("mark").waitFor();
  const trouvees = await page.locator("[data-resultat]").count();
  const passages = await page.locator("[data-resultat]:has(mark)").count();
  const distantes = await page.getByText("Trouvé par la messagerie", { exact: true }).count();
  // Les quatre lettres du même expéditeur ne proposent qu’une seule fiche.
  await page.goto(new URL("/recherche?requete=noa&perimetre=reception", base).href);
  await page.getByText("Résultats complétés par la messagerie.", { exact: true }).waitFor();
  const fiches = page.getByRole("button", { name: /Limiter à cet expéditeur/ });
  const personnes = await fiches.count();
  await fiches.first().click();
  const filtre = page.getByRole("button", { name: /Retirer le critère Expéditeur.*noa@recette\.test/ });
  await filtre.waitFor();
  const expediteurs = new URL(page.url()).searchParams.getAll("expediteur").length;
  console.log(JSON.stringify({ index, trouvees, passages, distantes, personnes, expediteurs }));
} finally {
  await navigateur.close();
}
