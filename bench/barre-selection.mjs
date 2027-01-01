// Sonde d’acceptation de la carte « Garder visible la barre d’actions de la sélection » :
// la barre apparaît à la première coche, dit la touche de chacune de ses actions, reste
// dans l’écran au bout de la liste, marque non lue une plage par Maj+U et se referme.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const adresse = execFileSync(
  "python3",
  ["-B", fileURLToPath(new URL("./barre-selection.py", import.meta.url))],
  { encoding: "utf8" },
).trim();

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(15000);
  await connecter(page, base, adresse, adresse);
  const lignes = page.locator("main [data-fil]");
  await lignes.nth(29).waitFor();
  const barre = page.getByRole("toolbar", { name: "Actions sur la sélection" });
  const avatars = page.locator("main li:has([data-fil]) label");

  await avatars.nth(0).click();
  // Les trois commandes principales se distinguent dès l’apparition de la barre.
  const apparitions = await barre.evaluateAll((barres) =>
    barres.filter((outil) => {
      const principales = Array.from(outil.querySelectorAll("[data-principale]"));
      const corbeille = outil.querySelector('[data-raccourci="supprimerSelection"]');
      const archive = outil.querySelector('[data-raccourci="archiverSelection"]');
      return principales.length === 3 && !archive &&
        ["Répondre plus tard", "Mettre de côté", "Marquer comme non lu"].every(
          (nom, i) => principales[i].innerText === nom && principales[i].offsetHeight > corbeille.offsetHeight,
        );
    }).length,
  );
  const touches = await barre.locator("button[aria-keyshortcuts]:visible").count();
  // Au bout de la liste, la barre reste en haut de l’écran.
  await lignes.nth(29).scrollIntoViewIfNeeded();
  const boite = await barre.boundingBox();
  const restees = Number(boite !== null && boite.y >= 0 && boite.y + boite.height <= 900);

  // Maj+clic étend la sélection, Maj+U la marque non lue : elle passe dans « Nouveaux ».
  await avatars.nth(1).click({ modifiers: ["Shift"] });
  await page.keyboard.press("Shift+U");
  await page.waitForFunction(
    () => document.querySelectorAll('[data-section="nouveaux"] [data-fil]').length > 1,
  );
  const nouveaux = await page.locator('[data-section="nouveaux"] [data-fil]').count();

  // « Fermer la sélection » referme la barre et décoche tout.
  await avatars.nth(5).click();
  await page.getByRole("button", { name: "Fermer la sélection" }).click();
  await barre.waitFor({ state: "detached" });
  const cochees = await page
    .locator("main li:has([data-fil]) input[type=checkbox]")
    .evaluateAll((cases) => cases.filter((c) => c.checked).length);
  const fermees = Number(cochees === 0);
  console.log(JSON.stringify({ apparitions, touches, restees, nouveaux, fermees }));
} finally {
  await navigateur.close();
}
