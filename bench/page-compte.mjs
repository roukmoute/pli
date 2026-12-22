// L’avatar mène aux boîtes, aux rubriques puis à une ligne de déconnexion séparée.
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
  const boite = page.getByRole("button", { name: adresse, exact: true });
  await boite.waitFor();
  const boites = await boite.evaluate((ligne) => {
    const avatar = ligne.querySelector('[role="img"]');
    const nom = ligne.querySelector("strong");
    const adresse = ligne.querySelector("bdi");
    return Number(
      avatar?.clientWidth > 0 && nom?.textContent.trim().length > 0 &&
      nom.getBoundingClientRect().bottom <= adresse.getBoundingClientRect().top,
    );
  });
  const nav = page.getByRole("navigation", { name: "Rubriques" });
  const rubriques = await nav.getByRole("link").count();
  const icones = await nav.locator("a svg").count();
  const cadre = await nav.boundingBox();
  const sorties = await page.getByRole("button", { name: "Se déconnecter", exact: true })
    .evaluateAll((boutons, bas) => boutons.filter((b) => b.getBoundingClientRect().top > bas).length,
      cadre.y + cadre.height);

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
