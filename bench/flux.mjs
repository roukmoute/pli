import assert from "node:assert/strict";
import { banc, CAISSE, INFOLETTRE, outils } from "./classement-commun.mjs";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const adresse = banc("--preparer");
// Lecture directe de la boîte, sans passer par le webmail.
const boite = () => JSON.parse(banc(adresse));

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({
    viewport: { width: 1280, height: 900 },
  });
  page.setDefaultTimeout(9000);
  await connecter(page, base, adresse, adresse);
  const { accepter, attendre, ouvrir, objets, servis } = outils(page, base);
  // Après le rattachement arrivent une infolettre et deux reçus.
  banc("--livrer", "infolettre", adresse, "Lettre de mars");
  banc("--livrer", "caisse", adresse, "Reçu 1", "Reçu 2");
  await accepter(INFOLETTRE, "flux");
  await accepter(CAISSE, "justificatifs");
  await attendre(
    async () => (await servis("justificatifs")).length === 2,
    "Les deux reçus ne sont pas arrivés aux Justificatifs.",
  );
  const luesAvant = boite().lues.length;

  // Le Flux présente l’infolettre dans une carte, avec l’aperçu de son corps.
  await ouvrir("Flux");
  const carte = page.getByRole("article", {
    name: "Lettre de mars",
    exact: true,
  });
  await carte.waitFor();
  const cartes = await page.getByRole("article").count();
  const cadre = 'iframe[title="Contenu du message"]';
  await carte
    .frameLocator(cadre)
    .getByText("Lettre de l’atelier. Lettre de mars.")
    .waitFor();
  const apercus = await carte.locator(cadre).count();
  if (process.env.PLI_CAPTURE_FLUX)
    await page.screenshot({ path: process.env.PLI_CAPTURE_FLUX });
  // L’aperçu n’ouvre pas la lettre : la messagerie ne la voit pas lue.
  const lus = boite().lues.length - luesAvant;

  // La carte rejoint sa lettre dans son fil, puis le retour retrouve la carte.
  await carte.getByRole("button", { name: /Lettre de mars/ }).click();
  await page
    .getByRole("heading", { name: "Lettre de mars", exact: true, level: 1 })
    .waitFor();
  const dansSonFil = /^\/fil\/.+\/message\/\d+-\d+-\d+$/.test(
    new URL(page.url()).pathname,
  );
  await page.getByRole("button", { name: /Retour/ }).click();
  await page
    .getByRole("heading", { name: "Flux", exact: true, level: 1 })
    .waitFor();
  await page.waitForFunction(() =>
    document.activeElement?.textContent.includes("Lettre de mars"),
  );
  const rejoints = Number(dansSonFil);

  // Les Justificatifs listent les reçus dans l’ordre chronologique que sert l’API,
  // du plus récent au plus ancien, sans extrait.
  await ouvrir("Justificatifs");
  await page.locator("main [data-fil]").first().waitFor();
  const recus = await objets();
  assert.deepEqual(recus, await servis("justificatifs"));
  assert.deepEqual([...recus].sort(), ["Reçu 1", "Reçu 2"]);
  assert.equal(await page.getByText("Lettre de l’atelier. Reçu 2.").count(), 0);
  assert.equal(await page.getByRole("article").count(), 0);
  if (process.env.PLI_CAPTURE_JUSTIFICATIFS)
    await page.screenshot({ path: process.env.PLI_CAPTURE_JUSTIFICATIFS });
  console.log(
    JSON.stringify({ cartes, apercus, lus, rejoints, recus: recus.length }),
  );
} finally {
  await navigateur.close();
}
