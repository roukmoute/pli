// Sonde d’acceptation de la carte « Sélectionner une plage de fils avec Maj et les
// raccourcis usuels » : Maj+clic coche la plage depuis le dernier avatar coché, Échap vide
// la sélection, Maj+J l’étend au clavier, Ctrl+A coche tout et Ctrl+clic coche un fil
// sans l’ouvrir. Une plage cochée part enfin d’un seul geste dans « Nouveaux ».
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const adresse = execFileSync(
  "python3",
  ["-B", fileURLToPath(new URL("./selection-plage.py", import.meta.url))],
  { encoding: "utf8" },
).trim();

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(15000);
  await connecter(page, base, adresse, adresse);
  const lignes = page.locator("main [data-fil]");
  await lignes.nth(4).waitFor();
  const avatars = page.locator("main li:has([data-fil]) label");
  const cases = page.locator("main li:has([data-fil]) input[type=checkbox]");
  // La sélection suit le geste dans la même tâche : il suffit de relire les cases.
  const cochees = () => cases.evaluateAll((liste) => liste.filter((c) => c.checked).length);

  await avatars.nth(0).click();
  await avatars.nth(3).click({ modifiers: ["Shift"] });
  const plage = await cochees();
  await page.keyboard.press("Escape");
  const videes = await cochees();

  await lignes.nth(1).focus();
  await page.keyboard.press("Shift+J");
  await page.keyboard.press("Shift+J");
  const clavier = await cochees();
  await page.keyboard.press("ControlOrMeta+a");
  const toutes = await cochees();

  await page.keyboard.press("Escape");
  await lignes.nth(2).click({ modifiers: ["ControlOrMeta"] });
  const basculees = await cochees();
  const ouvertures = Number(new URL(page.url()).pathname.startsWith("/fil/"));

  // Une plage cochée part d’un seul geste : marquées non lues, ses lignes passent dans
  // « Nouveaux ».
  await page.keyboard.press("Escape");
  await avatars.nth(0).click();
  await avatars.nth(1).click({ modifiers: ["Shift"] });
  await page.getByRole("button", { name: "Marquer comme non lu", exact: true }).click();
  const nouvelles = page.locator('[data-section="nouveaux"] [data-fil]');
  await page.waitForFunction(
    () => document.querySelectorAll('[data-section="nouveaux"] [data-fil]').length > 1,
  );
  const nouveaux = await nouvelles.count();
  console.log(
    JSON.stringify({ plage, videes, clavier, toutes, basculees, ouvertures, nouveaux }),
  );
} finally {
  await navigateur.close();
}
