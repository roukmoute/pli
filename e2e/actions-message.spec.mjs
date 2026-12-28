import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { entrer, expect, test } from "./instance.mjs";

const sonde = fileURLToPath(new URL("../bench/originaux.py", import.meta.url));
const imap = (...args) =>
  execFileSync("python3", ["-B", sonde, ...args], { encoding: "utf8" }).trim();

test("les trois points superposent les actions de la lettre choisie", async ({ page, instance }) => {
  const adresse = imap("--preparer");
  await entrer(page, instance.direct, adresse);
  await page.getByRole("button", { name: /Dernier billet/ }).click();
  const corps = page.getByTitle("Contenu du message");
  await corps.waitFor();
  const plus = (objet) =>
    page.getByLabel(`Plus · Actions pour ce message · ${objet}`, { exact: true });
  const premier = plus("Premier billet");
  const dernier = plus("Dernier billet");
  const menu = page.getByRole("group", { name: "Actions pour ce message" });
  for (const [width, height] of [[320, 625], [390, 844], [844, 390], [1257, 900]]) {
    await page.setViewportSize({ width, height });
    await dernier.scrollIntoViewIfNeeded();
    await expect(dernier).toBeInViewport();
    const avant = await corps.boundingBox();
    await dernier.click();
    await expect(menu).toBeInViewport({ ratio: 0.99 });
    expect(await corps.boundingBox()).toEqual(avant);
    await expect(menu.getByRole("button", { name: "Répondre", exact: true })).toBeVisible();
    await expect(menu.getByRole("button", { name: "Transférer", exact: true })).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(menu.getByRole("button", { name: "Répondre", exact: true })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(menu.getByRole("button", { name: "Transférer", exact: true })).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(menu.getByRole("button", { name: "Répondre", exact: true })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(dernier).toBeFocused();
  }
  await dernier.click();
  await expect(menu.getByRole("link", { name: /Voir la fiche de/ })).toHaveAttribute(
    "href", /\/correspondant.*#atelier%40recette.test/,
  );
  // Le corps vit dans une iframe isolée du reste de Pli.
  await corps.contentFrame().locator("body").click({ position: { x: 8, y: 8 } });
  await expect(menu).toBeHidden();
  await dernier.click();
  await premier.click();
  await expect(menu).toHaveCount(1);
  const carte = page.getByRole("article").filter({ has: premier });
  await carte.getByRole("button", { name: "Déplacer vers Indésirables" }).click();
  await expect(page.locator("[data-confirmation]")).toHaveText("Message placé dans les indésirables");
  await expect.poll(() => JSON.parse(imap("--dossiers", adresse))).toEqual({
    INBOX: ["Dernier billet"], Spam: ["Premier billet"],
  });
  await expect(premier).toHaveCount(0);
  await expect(dernier).toBeVisible();
  await page.reload();
  await expect(dernier).toBeVisible();
  await expect(premier).toHaveCount(0);
});
