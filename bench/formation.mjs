// Sonde d’acceptation de la carte « Apprendre à trier son courrier, comme la formation de
// HEY » : une boîte neuve est invitée à la formation en tête de sa Réception. Trois lettres
// d’exemple reçoivent chacune leur bonne réponse, la fin récapitule les deux manières de
// classer, puis l’invitation ne revient plus ; « Nouveaux expéditeurs » relance la formation.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const adresse = execFileSync(
  "python3",
  ["-B", fileURLToPath(new URL("./barre-lettre.py", import.meta.url))],
  { encoding: "utf8" },
).trim();

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(15000);
  await connecter(page, base, adresse, adresse);
  const invitation = page.getByRole("link", { name: /Apprenez à trier votre courrier/ });
  await page.locator("main [data-fil]").first().waitFor();
  await invitation.waitFor();
  const invitations = await invitation.count();

  await invitation.click();
  let justes = 0;
  for (const [objet, reponse] of [
    ["Dîner samedi chez nous ?", /^« C’est une personne/],
    ["Les nouvelles de décembre", /^« C’est une lettre d’information/],
    ["Votre commande n° 48213 est confirmée", /^« C’est un reçu/],
  ]) {
    await page.getByRole("heading", { name: objet }).waitFor();
    await page.getByRole("button", { name: reponse }).click();
    const avis = page.getByRole("status").filter({ hasText: /^(Exactement|Pas tout à fait)\./ });
    await avis.waitFor();
    justes += Number((await avis.textContent()).startsWith("Exactement."));
    await page.getByRole("button", { name: "Suivante", exact: true }).click();
  }
  await page.getByRole("heading", { name: "Vous avez compris", level: 1 }).waitFor();
  const manieres = await page
    .getByRole("heading", { name: /^La manière (automatique|manuelle)$/, level: 2 })
    .count();
  await page.getByRole("button", { name: "Compris, merci", exact: true }).click();
  await page.getByRole("heading", { name: "Réception", exact: true }).waitFor();
  await page.reload();
  await page.locator("main [data-fil]").first().waitFor();
  const restes = await invitation.count();

  await page.goto(new URL("/nouveaux-expediteurs", base).href);
  const relances = await page.getByRole("link", { name: "Revoir la formation au tri" }).count();
  console.log(JSON.stringify({ invitations, justes, manieres, restes, relances }));
} finally {
  await navigateur.close();
}
