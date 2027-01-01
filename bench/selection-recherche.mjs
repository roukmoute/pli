// Une recherche plus longue que la première page. La seconde lecture vérifie
// l’état réel des mails, y compris ceux dont la ligne n’était pas chargée.
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const script = fileURLToPath(new URL("./barre-selection.py", import.meta.url));
const boite = (nombre) =>
  execFileSync("python3", ["-B", script, String(nombre)], { encoding: "utf8" }).trim();
const adresse = boite(35);
const autre = boite(3);

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage();
  page.setDefaultTimeout(20000);
  await connecter(page, base, adresse, adresse);
  await page.locator("main [data-fil]").nth(4).waitFor();
  // Les trois plus anciens bulletins de l’autre boîte sont hors de la première page.
  const ajout = await page.request.post(new URL("/api/v1/accounts", base).href, {
    data: { address: autre, password: autre },
  });
  assert.ok(ajout.ok());
  await page.goto(new URL("/recherche?requete=Bulletin&perimetre=reception", base).href);
  const cases = page.locator("main li:has([data-resultat]) input:enabled");
  await cases.first().click();
  await cases.nth(2).click({ modifiers: ["Shift"] });
  await page.getByText("3 fils sélectionnés", { exact: true }).waitFor();
  const plage = await page.locator("li:has([data-resultat]) input:checked").count();
  await page.getByRole("checkbox", { name: "Tout sélectionner" }).click();
  await page.getByText("38 fils sélectionnés", { exact: true }).waitFor();
  const affiches = await page.locator("[data-resultat]").count();
  await page.getByRole("button", { name: "Marquer comme non lu", exact: true }).click();
  await page.locator("[data-confirmation]").waitFor();
  await page.reload();
  await cases.first().waitFor();
  await page.getByRole("button", { name: "Plus de résultats" }).click();
  await cases.nth(37).waitFor();
  const traites = await page.locator("[data-resultat][data-non-lu]").count();
  console.log(JSON.stringify({ plage, affiches, traites }));
} finally {
  await navigateur.close();
}
