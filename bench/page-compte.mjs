// Sonde d’acceptation de la carte « Ouvrir une page de compte depuis l’avatar » : l’avatar
// mène à « Comptes et réglages », qui montre la boîte, quatre rubriques avec leur icône et
// « Se déconnecter » ; une rubrique s’ouvre au clavier, et Retour rend la Réception.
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
  await page.locator("main [data-fil]").first().waitFor();
  await page.locator('header a[href="/compte"]').click();
  await page.getByRole("heading", { name: "Comptes et réglages", level: 1 }).waitFor();
  const pages = Number(new URL(page.url()).pathname === "/compte");
  await page.getByRole("button", { name: adresse, exact: true }).waitFor();
  const boites = await page.getByRole("button", { name: adresse, exact: true }).count();
  const nav = page.getByRole("navigation", { name: "Rubriques" });
  const rubriques = await nav.getByRole("link").count();
  const icones = await nav.locator("a svg").count();
  const sorties = await page.getByRole("button", { name: "Se déconnecter", exact: true }).count();

  // Au clavier : Tab jusqu’à « Règles », Entrée l’ouvre ; le retour rend la page de compte.
  await nav.getByRole("link", { name: "Règles", exact: true }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("heading", { name: "Règles", level: 1 }).waitFor();
  const clavier = 1;
  await page.goBack();
  await page.getByRole("button", { name: "Retour · Réception", exact: true }).click();
  await page.getByRole("heading", { name: "Réception", level: 1 }).waitFor();
  const retours = Number(new URL(page.url()).pathname === "/reception");
  console.log(JSON.stringify({ pages, boites, rubriques, icones, sorties, clavier, retours }));
} finally {
  await navigateur.close();
}
