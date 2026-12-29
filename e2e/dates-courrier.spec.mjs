import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { entrer, expect, test } from "./instance.mjs";

test.use({ timezoneId: "Europe/Paris" });

test("les dates basculent à minuit dans la Réception déjà ouverte", async ({ page, instance }) => {
  const script = fileURLToPath(new URL("../bench/barre-selection.py", import.meta.url));
  const adresse = execFileSync("python3", ["-B", script], { encoding: "utf8" }).trim();
  await entrer(page, instance.direct, adresse);
  const lignes = page.locator("main [data-fil]");
  const date = (numero) => lignes.filter({ hasText: `Bulletin ${numero}` }).locator("time");
  await expect(date("30")).toBeVisible();
  await page.clock.install({ time: new Date("2026-11-02T22:59:30Z") });
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(date("30")).toHaveText("15:00");
  await expect(date("30")).toHaveAttribute("title", /2 novembre 2026 à 15:00/);
  await expect(date("30")).toHaveAttribute("datetime", "2026-11-02T14:00:00.000Z");
  await expect(date("15")).toHaveText("00:00");
  await expect(date("14")).toHaveText("Hier à 23:00");
  const ordre = () => lignes.evaluateAll((elements) => elements.map((el) => el.dataset.fil));
  const avant = await ordre();
  await page.clock.fastForward(31_000);
  await expect(date("30")).toHaveText("Hier à 15:00");
  await expect(date("15")).toHaveText("Hier à 00:00");
  await expect(date("14")).toHaveText("01/11/2026");
  expect(await ordre()).toEqual(avant);
});
