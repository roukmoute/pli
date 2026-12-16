// Sonde d’acceptation de la carte « Refaire la barre d’actions sous la lettre » : la barre
// compacte montre cinq commandes, chacune avec sa touche ; M ouvre Plus et ses commandes
// secondaires, Échap le referme et rend le focus ; « Marquer comme non lu » rend la liste,
// où le fil a rejoint « Nouveaux ».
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
  await page.locator("main [data-fil]", { hasText: "Fête des voisins" }).click();
  await page.getByRole("heading", { name: "Fête des voisins", level: 1 }).waitFor();
  const plus = page.getByRole("button", { name: "Plus", exact: true });
  await plus.waitFor();
  const barre = plus.locator("xpath=..");
  const principales = await barre.locator(":scope > button").count();
  const touches = await barre.locator(":scope > button[aria-keyshortcuts]").count();

  await page.locator("main h1").click();
  await page.keyboard.press("m");
  const menu = page.getByRole("group", { name: "Plus" });
  await menu.waitFor();
  const attendues = [
    "Répondre à tous",
    "Transférer",
    "Marquer comme non lu",
    "Imprimer",
    "Afficher les en-têtes",
  ];
  let secondaires = 0;
  for (const nom of attendues)
    secondaires += await menu.getByRole("button", { name: nom, exact: true }).count();
  secondaires += await menu.getByRole("link", { name: "Télécharger l’EML" }).count();
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "detached" });
  const rendus = Number(await plus.evaluate((b) => b === document.activeElement));

  await plus.click();
  await menu.getByRole("button", { name: "Marquer comme non lu", exact: true }).click();
  await page.getByRole("heading", { name: "Réception", level: 1 }).waitFor();
  const nouveaux = await page
    .locator('[data-section="nouveaux"] [data-fil]', { hasText: "Fête des voisins" })
    .count();
  console.log(JSON.stringify({ principales, touches, secondaires, rendus, nouveaux }));
} finally {
  await navigateur.close();
}
