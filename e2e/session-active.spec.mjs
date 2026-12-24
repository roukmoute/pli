import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { connecter, executable } from "../bench/navigateur.mjs";
import { alice, secret } from "./banc.mjs";
import { expect, test } from "./instance.mjs";

test("Seul le navigateur de confiance retrouve le courrier après fermeture et la déconnexion y met fin", async ({
  instance,
}) => {
  const profil = await mkdtemp(join(tmpdir(), "pli-session-"));
  const ouvrir = () => chromium.launchPersistentContext(profil, {
    executablePath: executable(),
    headless: true,
    ignoreHTTPSErrors: true,
  });
  const adresse = new URL("/reception", instance.base).href;
  let contexte = await ouvrir();
  async function revenir() {
    await contexte.close();
    contexte = await ouvrir();
    const autre = await contexte.newPage();
    await autre.goto(adresse);
    return autre;
  }
  try {
    let page = await contexte.newPage();
    const debut = Date.now() / 1000;
    await connecter(page, instance.base, alice, secret, true, { delaiAnnulation: null });
    const cookie = (await contexte.cookies()).find(c => c.name === "__Host-pli_session");
    expect(cookie?.expires).toBeGreaterThan(debut + 29 * 86400);
    expect(cookie?.secure && cookie.httpOnly && cookie.sameSite === "Strict").toBe(true);
    page = await revenir();
    await expect(page.getByRole("heading", { name: "Réception", exact: true })).toBeVisible();
    await page.locator('header a[href="/compte"]').first().click();
    await page.getByRole("button", { name: "Se déconnecter" }).click();
    await expect(page.getByRole("heading", { name: "Connexion" })).toBeVisible();
    page = await revenir();
    await expect(page.getByRole("heading", { name: "Connexion" })).toBeVisible();
    await connecter(page, instance.base, alice, secret, false, { delaiAnnulation: null });
    expect((await contexte.cookies()).find(c => c.name === "__Host-pli_session")?.expires).toBe(-1);
    page = await revenir();
    await expect(page.getByRole("heading", { name: "Connexion" })).toBeVisible();
  } finally {
    await contexte.close();
    await rm(profil, { recursive: true, force: true });
  }
});
