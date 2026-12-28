import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { entrer, expect, test } from "./instance.mjs";

const script = fileURLToPath(new URL("../bench/corbeille.py", import.meta.url));
const banc = (arg) => execFileSync("python3", ["-B", script, arg], { encoding: "utf8" }).trim();

test("la mise à la Corbeille se confirme dans une seule bulle sans déplacer le courrier", async ({ page, instance }) => {
  const adresse = banc("--preparer");
  await entrer(page, instance.direct, adresse);
  const bulle = page.locator("[data-bulles] [data-confirmation]");
  const ligne = page.locator("main [data-fil]", { hasText: "Fil A" });
  for (const [width, height, fils, texte] of [
    [1280, 800, ["B"], "1 fil mis dans la Corbeille"],
    [320, 620, ["C", "D"], "2 fils mis dans la Corbeille"],
  ]) {
    await page.setViewportSize({ width, height });
    for (const fil of fils)
      await page.getByRole("checkbox", { name: `Sélectionner Fil ${fil}`, exact: true }).check();
    await page.getByRole("button", { name: "Supprimer la sélection", exact: true }).click();
    await expect(bulle).toHaveText(texte);
    await expect(bulle).toBeInViewport({ ratio: 1 });
    await expect(bulle).toHaveCSS("pointer-events", "none");
    const cadre = await bulle.boundingBox();
    expect(Math.abs(cadre.x + cadre.width / 2 - width / 2)).toBeLessThan(2);
    expect(cadre.y).toBeLessThan(height / 4);
    const avant = await ligne.boundingBox();
    await expect(bulle).toHaveCount(0, { timeout: 6000 });
    expect(await ligne.boundingBox()).toEqual(avant);
  }
});

test("deux boîtes réunies donnent une seule confirmation pour les deux fils", async ({ page, instance }) => {
  const a = banc("--preparer");
  const b = banc("--preparer");
  await entrer(page, instance.direct, a);
  const ajout = await page.request.post(instance.direct + "/api/v1/accounts", {
    data: { address: b, password: b },
  });
  expect(ajout.ok()).toBe(true);
  await page.reload();
  await expect(page.getByText("2 boîtes réunies")).toBeVisible();
  const cases = page.getByRole("checkbox", { name: /Sélectionner Fil B/ });
  await expect(cases).toHaveCount(2);
  await cases.first().check();
  await cases.last().check();
  await page.getByRole("button", { name: "Supprimer la sélection", exact: true }).click();
  await expect(page.locator("[data-confirmation]")).toHaveText("2 fils mis dans la Corbeille");
  for (const adresse of [a, b])
    expect(JSON.parse(banc(adresse)).corbeille).toEqual(["Fil B"]);
});
