import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { petitesCibles } from "../bench/mobile.mjs";
import { entrer, expect, test } from "./instance.mjs";

const banc = (...args) =>
  execFileSync("python3", [
    "-B", fileURLToPath(new URL("../bench/tri-compact.py", import.meta.url)), ...args,
  ], { encoding: "utf8" }).trim();

const bouton = (zone, name) => zone.getByRole("button", { name, exact: true });
const article = (page, nom) => page.getByRole("article", { name: nom + "@recette.test" });

async function preparer(page, base) {
  const adresse = banc("boite-avec-corbeille");
  await entrer(page, base, adresse);
  banc("expediteurs", adresse, "1");
  const invitation = page.getByRole("button", { name: /Nouveaux expéditeurs\s+3$/ });
  await expect(invitation).toBeVisible();
  expect((await invitation.boundingBox()).x).toBeLessThan((await page.locator("main h1").boundingBox()).x + 25);
  await invitation.click();
  await expect(page.locator("main article")).toHaveCount(3);
  return adresse;
}

test("l’aperçu permet d’accepter en Réception puis de lire ou répondre à la bonne lettre", async ({ page, instance }) => {
  const adresse = await preparer(page, instance.direct);
  const club = article(page, "club");
  const sujet = club.getByRole("button", { name: /^Prochaine séance/ });
  await sujet.click();
  await expect(club.getByText(adresse, {exact: true})).toBeVisible();
  await expect(club.getByTitle("Contenu du message")).toBeVisible();
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(bouton(club, "Marquer comme lu")).toBeInViewport();
    expect(await petitesCibles(page)).toEqual([]);
    expect(await page.locator("main").evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  }
  const marque = page.waitForResponse(r => r.url().endsWith("/open"));
  await bouton(club, "Marquer comme lu").click();
  expect((await marque).ok()).toBe(true);
  await expect(club).toHaveCount(0);
  const jardin = article(page, "jardin");
  await jardin.getByRole("button", { name: /^Semis de printemps/ }).click();
  await bouton(jardin, "Répondre").click();
  await expect(page).toHaveURL(/\/ecrire\//);
  await expect(page.locator('main button[title*="jardin@recette.test"]')).toBeVisible();
});

test("vider le tri demande confirmation et laisse le prochain envoi revenir au tri", async ({ page, instance }) => {
  const adresse = await preparer(page, instance.direct);
  const vider = bouton(page, "Tout vider…");
  await vider.click();
  const fenetre = page.getByRole("dialog");
  await expect(fenetre.getByText(adresse, { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(fenetre).toBeHidden();
  await expect(page.locator("main article")).toHaveCount(3);
  await vider.click();
  await bouton(fenetre, "Retour au tri").click();
  await expect(fenetre).toBeHidden();
  await vider.click();
  await bouton(fenetre, "Tout mettre à la Corbeille").click();
  await expect(page.getByText("Les messages en attente ont rejoint la Corbeille.")).toBeVisible();
  await expect(page.locator("main article")).toHaveCount(0);
  const api = async (route) => (await page.request.get(instance.direct + "/api/v1/" + route)).json();
  const historique = await api("screener/historique?details=true");
  expect(historique.expediteurs).toEqual([]);
  await bouton(page, "Terminé").click();
  await expect(page.getByRole("heading", { name: "Réception" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Nouveaux expéditeurs/ })).toHaveCount(0);
  banc("expediteurs", adresse, "1");
  await expect(page.getByRole("button", { name: /Nouveaux expéditeurs\s+3$/ })).toBeVisible();
});
