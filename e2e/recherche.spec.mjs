import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { debordements, petitesCibles } from "../bench/mobile.mjs";
import { entrer, expect, test } from "./instance.mjs";

test("Rechercher au clavier, préciser la demande sur téléphone, ouvrir puis retrouver le résultat", async ({
  instance,
  page,
}) => {
  const adresse = execFileSync(
    "python3",
    ["-B", fileURLToPath(new URL("../bench/recherche-complete.py", import.meta.url))],
    { encoding: "utf8" },
  ).trim();
  await entrer(page, instance.direct, adresse);
  await page.locator("main [data-fil]").nth(3).waitFor();
  await page.getByRole("button", { name: "Rechercher", exact: true }).click();
  const champ = page.getByRole("searchbox");
  await champ.fill("tondeuse");
  await champ.press("Enter");
  const lignes = page.locator("main [data-resultat]");
  await expect(lignes).toHaveCount(3);
  await expect(page.locator("header").getByRole("searchbox")).toHaveValue("tondeuse");
  await expect(page.getByRole("heading", { name: "Correspondants" })).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 844 });
  const panneau = page.getByRole("form", { name: "Recherche avancée" });
  await expect(panneau).toBeHidden();
  await page.getByRole("button", { name: "Affiner les résultats" }).click();
  await panneau.getByLabel("Aucun de ces mots").fill("jardin");
  await panneau.getByLabel("Cette expression exacte").fill("compte rendu");
  expect(await debordements(page)).toEqual([]);
  expect(await petitesCibles(page)).toEqual([]);
  await panneau.getByRole("button", { name: "Appliquer les critères" }).click();
  await expect(panneau).toBeHidden();
  await expect(lignes).toHaveCount(1);
  await expect(lignes.first()).toContainText("Compte rendu");
  await expect(lignes.first()).toContainText("Trouvé par la messagerie");
  const chemin = page.url();
  expect(new URL(chemin).searchParams.get("sans")).toBe("jardin");
  expect(new URL(chemin).searchParams.get("expression")).toBe("compte rendu");
  expect(await debordements(page)).toEqual([]);
  await lignes.first().press("Enter");
  await expect(page.frameLocator("main iframe").getByText(/Pensez à rendre la tondeuse/)).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(chemin);
  await expect(lignes.first()).toBeFocused();
  await expect(lignes.locator("mark").filter({ hasText: /tondeuse/i })).toHaveCount(1);
});
