import AxeBuilder from "@axe-core/playwright";
import { expect } from "@playwright/test";
import { connecter } from "../bench/navigateur.mjs";
import { alice, livrer, secret, test } from "./banc.mjs";

// Règles WCAG 2.2 A et AA. Seules les violations sérieuses ou critiques bloquent.
async function violations(page) {
  const { violations: trouvees } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  return trouvees
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    .map(
      (v) =>
        `${v.id} (${v.impact}) : ${v.nodes.map((n) => n.target.join(" ")).join(" ; ")}`,
    );
}

test("Ni la connexion ni les écrans du courrier ne montrent de violation axe sérieuse ou critique", async ({ page, banc }) => {
  await page.goto(new URL("/reception", banc.base).href);
  await page.getByLabel("Adresse de messagerie").waitFor();
  expect(await violations(page), "connexion").toEqual([]);

  await connecter(page, banc.base, alice, secret);
  await expect(page.locator("[data-fil]").first()).toBeVisible();
  expect(await violations(page), "Réception").toEqual([]);
  await page.locator("main li:has([data-fil]) label").first().click();
  await expect(page.getByRole("toolbar", { name: "Actions sur la sélection" })).toBeVisible();
  expect(await violations(page), "actions sur la sélection").toEqual([]);
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("dialog").waitFor();
  expect(await violations(page), "menu").toEqual([]);
  await page.keyboard.press("Escape");

  await livrer("correspondant");
  await page.goto(new URL("/nouveaux-expediteurs", banc.base).href);
  await page.getByRole("article").first().waitFor();
  expect(await violations(page), "nouveaux expéditeurs").toEqual([]);

  await page.goto(new URL("/reception", banc.base).href);
  await page.locator("[data-fil]").first().click();
  await page.getByRole("button", { name: /Retour/ }).waitFor();
  await expect(page.frameLocator("iframe").locator("body")).not.toBeEmpty();
  expect(await violations(page), "fil").toEqual([]);

  await page.goto(new URL("/ecrire", banc.base).href);
  await page.getByLabel("À", { exact: true }).waitFor();
  expect(await violations(page), "rédaction").toEqual([]);

  await page.goto(new URL("/reception", banc.base).href);
  await page.getByRole("button", { name: "Rechercher" }).click();
  await page.getByRole("searchbox").fill("salle");
  await page.locator("[data-resultat]").first().waitFor();
  expect(await violations(page), "recherche rapide").toEqual([]);
  await page.getByRole("searchbox").press("Enter");
  await page.locator("main [data-resultat]").first().waitFor();
  expect(await violations(page), "résultats de recherche").toEqual([]);
});

test("La lettre de recyclage se lit et se classe sur téléphone et sur ordinateur", async ({
  page,
  banc,
}) => {
  await connecter(page, banc.base, alice, secret);
  const ligne = page.locator("main [data-lettre=recyclage]");
  const nouvelle = page.locator("[data-section=nouveaux] [data-lettre=recyclage]");
  const lue = page.locator("[data-section=deja_vus] [data-lettre=recyclage]");
  await expect(nouvelle).toBeVisible();
  for (const [width, height] of [[1253, 900], [390, 844], [320, 760]]) {
    await page.setViewportSize({ width, height });
    await ligne.click();
    const lettre = page.getByRole("article");
    await expect(lettre).toContainText(alice);
    await expect(lettre.locator("time")).toBeVisible();
    expect((await lettre.boundingBox()).width).toBeGreaterThan(width * 0.8);
    const liens = lettre.getByRole("link", { name: "Régler le recyclage" });
    await expect(liens).toHaveCount(2);
    if (width === 390) expect(await violations(page), "lettre de recyclage").toEqual([]);
    await liens.last().click();
    const flux = page.getByLabel("Recycler le Flux après");
    await expect(flux).toHaveValue("90");
    if (width === 390) expect(await violations(page), "centre de recyclage").toEqual([]);
    expect(await page.locator("main").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.getByRole("button", { name: /^Configurer / }).first().click();
    await expect(page.getByLabel("Recycler après")).toBeFocused();
    await page.getByRole("button", { name: "Annuler" }).click();
    await expect(page.getByLabel("Adresse ou domaine")).toHaveValue("");
    await page.getByRole("button", { name: "Retour · Recyclez votre vieux courrier", exact: true }).click();
    await expect(lettre).toBeVisible();
    await page.getByRole("button", { name: "Retour · Réception", exact: true }).click();
    await expect(lue).toBeVisible();
    await expect(ligne).toHaveCount(1);
  }
  await lue.click();
  await page.getByRole("button", { name: "Marquer comme non lu" }).click();
  await expect(nouvelle).toBeVisible();
  await page.reload();
  await nouvelle.click();
  await page.getByRole("button", { name: "Retirer de Réception" }).click();
  await expect(page.locator("main [data-fil]").first()).toBeVisible();
  await expect(ligne).toHaveCount(0);
  await page.goto(new URL("/recyclage", banc.base).href);
  await page.getByRole("link", { name: /Relire la lettre/ }).click();
  await page.getByRole("button", { name: "Remettre en Réception" }).click();
  await expect(lue).toBeVisible();
  await lue.click();
  await page.keyboard.press("Escape");
  await expect(lue).toBeVisible();
});

test("Le guide du tri explique les destinations sans décider pour l’expéditeur", async ({ page, banc }) => {
  await connecter(page, banc.base, alice, secret);
  await page.locator("main [data-fil]").first().waitFor();
  await livrer("correspondant");
  await expect(page.getByRole("button", { name: /Nouveaux expéditeurs/ }).locator("strong")).toHaveText("1");
  const invitation = page.getByRole("link", { name: "Guide du tri" });
  const guide = page.getByRole("main", { name: "Où ranger vos mails ?" });
  const decisions = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/screener/decisions")) decisions.push(r.method());
  });
  await invitation.click();
  await expect(guide).toBeVisible();
  await expect(guide.getByRole("article")).toHaveCount(0);
  for (const [width, height] of [[1253, 780], [390, 844], [320, 760]]) {
    await page.setViewportSize({ width, height });
    expect(await guide.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    if (width === 390) expect(await violations(page), "guide du tri").toEqual([]);
  }
  await page.keyboard.press("Escape");
  await expect(invitation).toBeVisible();
  await invitation.click();
  const ouvrir = page.getByRole("button", { name: "Voir les nouveaux expéditeurs" });
  await ouvrir.click();
  const demande = page.getByRole("article", { name: "reliure@recette.test" });
  await expect(demande).toBeVisible();
  await invitation.click();
  await expect(guide).toBeVisible();
  await page.getByRole("button", { name: "Retour · Nouveaux expéditeurs", exact: true }).click();
  await expect(demande).toBeVisible();
  await page.getByRole("button", { name: "Terminé", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Réception", exact: true })).toBeVisible();
  await expect(invitation).toHaveCount(0);
  expect(decisions).toEqual([]);
});
