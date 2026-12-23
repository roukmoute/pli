import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { racine } from "./banc.mjs";
import { entrer, expect, test } from "./instance.mjs";

test.use({ ignoreHTTPSErrors: true });
const banc = (script, ...args) =>
  execFileSync("python3", ["-B", join(racine, "bench", script), ...args], {
    encoding: "utf8",
  }).trim();

test("le répondeur de Pli répond une seule fois après la fermeture de la page", async ({
  page,
  instance,
}) => {
  const boite = banc("regles.py", "boite");
  const auteur = banc("regles.py", "boite");
  await entrer(page, instance.base, boite, boite, {
    delaiAnnulation: null,
  });
  await page.goto(new URL("/absence", instance.base).href);
  const carte = page.getByRole("region", { name: boite });
  const actif = carte.getByRole("switch");
  await expect(actif).not.toBeChecked();
  await carte.getByRole("button", { name: "Modifier la réponse" }).click();
  const texte = "Bonjour, je vous répondrai lundi.";
  await carte.getByLabel("Message envoyé en réponse").fill(texte);
  await carte.getByRole("button", { name: "Enregistrer la réponse" }).click();
  await expect(carte.getByText(texte)).toBeVisible();
  await actif.click();
  await expect(carte.getByLabel(/Uniquement les expéditeurs/)).toBeChecked();
  await Promise.all([
    page.waitForResponse(
      (r) =>
        r.url().endsWith("/auto-reply") &&
        r.request().method() === "PUT" &&
        r.request().postDataJSON().nouveaux === true &&
        r.ok(),
    ),
    carte.getByLabel(/les nouveaux en attente/).check(),
  ]);
  await page.reload();
  await expect(carte.getByLabel(/les nouveaux en attente/)).toBeChecked();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => carte.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(new URL("/reception", instance.base).href);
  await expect(page.getByRole("link", { name: /Répondeur actif pour/ })).toContainText(boite);
  await page.close();

  const parent = banc("repondeur.py", "ecrire", boite, auteur);

  const lire = (adresse) => JSON.parse(banc("repondeur.py", "lire", adresse));
  await expect
    .poll(() => lire(auteur), { timeout: 45000 })
    .toEqual([
      {
        automatique: "auto-replied",
        de: boite,
        vers: auteur,
        parent,
        texte,
      },
    ]);
  expect(lire(boite)).toHaveLength(3);
  expect(lire(auteur)).toHaveLength(1);
});
