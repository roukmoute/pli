// Hors ligne, une lettre jamais ouverte attend la reconnexion, puis s’affiche d’elle-même.
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";
import { preparerBoite } from "./stockage.mjs";

const base = process.argv[2];
const adresse = preparerBoite();
const navigateur = await ouvrirNavigateur();
try {
  const contexte = await navigateur.newContext();
  contexte.setDefaultTimeout(12000);
  const page = await contexte.newPage();
  await connecter(page, base, adresse, adresse);
  await page.getByRole("button", { name: /Fil hors ligne/ }).click();
  // La lettre active se lit en ligne ; l’autre reste repliée, sans contenu chargé.
  const corps = page.getByTitle("Contenu du message");
  await corps.first().waitFor();
  const repliee = page.locator('button[data-lettre][aria-expanded="false"]');
  await contexte.setOffline(true);
  await repliee.click();
  const attente = page.getByText(/Contenu disponible à la reconnexion/);
  await attente.waitFor();
  const attentes = await attente.count();
  await contexte.setOffline(false);
  await corps.nth(1).waitFor();
  await attente.waitFor({ state: "detached" });
  console.log(
    JSON.stringify({ attentes, contenus: (await corps.count()) - 1 }),
  );
} finally {
  await navigateur.close();
}
