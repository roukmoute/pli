import { expect } from "@playwright/test";
import { debordements, FORMATS, zoomer } from "../bench/mobile.mjs";
import { connecter } from "../bench/navigateur.mjs";
import { alice, secret, test } from "./banc.mjs";

test("le menu garde son filtre en vue, y compris devant une longue liste de dossiers", async ({ page, banc }) => {
  const folders = Array.from({ length: 60 }, (_, i) => ({
    id: i + 10, path: `Études/${i}`, role: null, hidden: false,
  }));
  folders.push({ id: 80, path: "2026/Factures", role: null, hidden: false });
  await page.route("**/api/v1/folders", (route) => route.fulfill({ json: { folders } }));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await connecter(page, banc.base, alice, secret);
  const bouton = page.getByRole("button", { name: "Menu", exact: true });
  const menu = page.getByRole("dialog", { name: "Menu" });
  const champ = menu.getByRole("searchbox");
  const dernier = menu.getByRole("link", { name: "2026/Factures" });
  for (const width of [1440, 390, 320]) {
    const height = width === 320 ? 568 : 750;
    await page.setViewportSize({ width, height });
    await bouton.click();
    await expect(champ).toBeFocused();
    for (const name of ["Tous les fichiers", "Mes fichiers"]) {
      await expect(menu.getByRole("link", { name, exact: true })).toBeInViewport({ ratio: 1 });
    }
    await expect(dernier).toBeVisible();
    const cadre = await menu.boundingBox();
    expect(cadre.x + cadre.width / 2).toBeCloseTo(width / 2, 0);
    if (width < 640) expect(cadre.y + cadre.height).toBeCloseTo(height, 0);
    expect(await menu.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    const position = await champ.boundingBox();
    await dernier.scrollIntoViewIfNeeded();
    await expect(dernier).toBeInViewport();
    expect(await champ.boundingBox()).toEqual(position);
    await menu.locator("summary").filter({ hasText: "Dossiers" }).click();
    await expect(dernier).toBeHidden();
    await champ.click();
    await champ.pressSequentially("2026");
    await expect(dernier).toBeInViewport();
    await champ.clear();
    await expect(dernier).toBeHidden();
    await expect(menu.getByRole("link", { name: "Réception" })).toBeInViewport();
    await page.keyboard.press("Escape");
    await expect(bouton).toBeFocused();
  }
  await page.setViewportSize(zoomer(FORMATS[0], 2));
  await page.keyboard.press("h");
  await expect(champ).toBeFocused();
  expect(await debordements(page)).toEqual([]);
  await champ.fill("PDF");
  await expect(menu.getByRole("link", { name: "Tous les fichiers" })).toBeInViewport();
  await champ.clear();
  await page.keyboard.press("2");
  await expect(menu).toBeHidden();
  await expect(page.getByRole("heading", { name: "Flux", level: 1 })).toBeVisible();
});
