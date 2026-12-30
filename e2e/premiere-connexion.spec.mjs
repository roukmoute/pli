import { expect, test } from "./instance.mjs";
import { alice, secret } from "./banc.mjs";

async function connecter(page, base) {
  page.setDefaultTimeout(12000);
  await page.goto(base + "/reception");
  await page.getByLabel("Adresse de messagerie").fill(alice);
  await page.getByLabel("Secret de messagerie").fill(secret);
  await page.getByLabel("Appareil de confiance").check();
  await page.getByRole("button", { name: "Se connecter", exact: true }).click();
}

const bouton = (page, name) => page.getByRole("button", { name, exact: typeof name === "string" });

test("le premier tri porte uniquement sur la lettre de Pli, les conseils suivent sa lecture", async ({
  page,
  instance,
  browser,
}) => {
  const { direct } = instance;
  const ecritures = [];
  page.on("request", (r) => {
    if (r.method() !== "GET") ecritures.push(new URL(r.url()).pathname);
  });
  await connecter(page, direct);
  await expect(page.getByText(alice, { exact: true })).toBeVisible();
  await bouton(page, "C’est parti !").click();
  await bouton(page, "Suivant").click();
  await bouton(page, /Nouveaux expéditeurs 1/).click();
  await bouton(page, "Oui").click();
  const lettre = bouton(page, /Premiers pas dans Pli/);
  await expect(lettre).toBeVisible();
  expect(ecritures).toEqual(["/api/v1/session", "/api/v1/welcome"]);
  await lettre.click();
  await expect(page.getByRole("heading", { name: "Premiers pas dans Pli" })).toBeVisible();
  await expect(page.getByRole("article").getByText(alice, { exact: true }).first()).toBeVisible();
  await bouton(page, /Retour/).click();
  const nouveaux = page.locator('[data-section="nouveaux"] [data-lettre]');
  const bienvenue = page.locator('[data-section="deja_vus"] [data-lettre="bienvenue"]');
  await expect(bienvenue).toHaveCount(1);
  // Les cinq conseils et la lettre de recyclage déjà distribuée.
  await expect(nouveaux).toHaveCount(6);
  await page.locator('[data-lettre="tri"]').click();
  await bouton(page, "Retirer de Réception").click();
  await expect(nouveaux).toHaveCount(5);
  await page.reload();
  await expect(bienvenue).toHaveCount(1);
  await expect(nouveaux).toHaveCount(5);
  const autre = await browser.newPage();
  try {
    await connecter(autre, direct);
    await expect(autre.locator('[data-section="deja_vus"] [data-lettre="bienvenue"]')).toHaveCount(
      1,
    );
    await expect(autre.locator('[data-lettre="tri"]')).toHaveCount(0);
  } finally {
    await autre.close();
  }
});

test("sur mobile, refuser la visite laisse les vraies décisions intactes", async ({
  page,
  instance,
}) => {
  await page.setViewportSize({ width: 320, height: 680 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await connecter(page, instance.direct);
  for (const nom of ["C’est parti !", "Suivant", /Nouveaux expéditeurs 1/, "Non"]) {
    const cible = bouton(page, nom);
    await expect(cible).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    await cible.click();
  }
  await expect(page.getByRole("heading", { name: "Réception", exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Réception", exact: true })).toBeVisible();
  await expect(page.locator('[data-lettre="bienvenue"]')).toHaveCount(0);
});
