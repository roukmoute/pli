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
