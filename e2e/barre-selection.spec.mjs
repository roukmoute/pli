import { expect } from "@playwright/test";
import { connecter } from "../bench/navigateur.mjs";
import { alice, secret, test } from "./banc.mjs";

test("les avatars proposent la sélection au survol et au clavier, puis sur toute la liste", async ({ page, banc }) => {
  await connecter(page, banc.base, alice, secret);
  const cases = page.locator("main li:has([data-fil]) label");
  const premiere = cases.first().getByRole("checkbox");
  const ronds = cases.locator("span:has(> svg)").filter({ visible: true });
  const coches = cases.locator("svg:visible");
  await cases.nth(1).waitFor();
  await expect(ronds).toHaveCount(0);
  await premiere.hover();
  await expect(ronds).toHaveCount(1);
  await expect(coches).toHaveCount(0);
  await expect(premiere).not.toBeChecked();
  await premiere.click();
  await page.mouse.move(1, 1);
  await expect(premiere).toBeChecked();
  await expect(ronds).toHaveCount(await cases.count());
  await expect(coches).toHaveCount(1);
  const ligne = await page.locator("main li[data-choisi]").boundingBox();
  const coche = await ronds.first().boundingBox();
  expect(coche.x - ligne.x).toBeGreaterThanOrEqual(6);
  await page.keyboard.press("Escape");
  await expect(coches).toHaveCount(0);
  // Échap laisse le focus sur la case. Les initiales reviennent dès qu’on la quitte.
  await premiere.press("Tab");
  await expect(ronds).toHaveCount(0);
  await page.keyboard.press("Shift+Tab");
  await expect(premiere).toBeFocused();
  await expect(ronds).toHaveCount(1);
  await page.keyboard.press("Space");
  await expect(ronds).toHaveCount(await cases.count());
  await expect(coches).toHaveCount(1);
  await page.keyboard.press("Space");
  await page.keyboard.press("Tab");
  await expect(ronds).toHaveCount(0);
});

async function verifierCommandes(page, barre, hautPremierFil) {
  const principales = barre.locator("[data-principale]");
  await expect(principales).toHaveCount(3);
  await expect(principales).toHaveText(["Répondre plus tard", "Mettre de côté", /^Marquer comme (non )?lu$/], { useInnerText: true });
  await expect(barre.getByRole("button", { name: "Archiver la sélection" })).toHaveCount(0);
  const largeur = page.viewportSize().width;
  const corbeille = await barre.locator("[data-raccourci=supprimerSelection]").boundingBox();
  for (const bouton of await barre.getByRole("button").all()) {
    await expect(bouton).toBeInViewport({ ratio: 1 });
    const zone = await bouton.boundingBox();
    expect(Math.min(zone.width, zone.height)).toBeGreaterThanOrEqual(44);
    expect(zone.y + zone.height).toBeLessThanOrEqual(hautPremierFil);
  }
  for (const bouton of await principales.all()) {
    const zone = await bouton.boundingBox();
    const icone = await bouton.locator("svg").boundingBox();
    expect(await bouton.evaluate((b) => b.scrollWidth <= b.clientWidth
      && b.scrollHeight <= b.clientHeight && parseFloat(getComputedStyle(b).fontSize) > 0)).toBe(true);
    if (largeur > 864) {
      expect(zone.height).toBeGreaterThanOrEqual(100);
      expect(zone.height).toBeGreaterThan(corbeille.height);
      expect(zone.x + zone.width).toBeLessThan(corbeille.x);
      expect(icone.width).toBeGreaterThanOrEqual(30);
    } else {
      expect(zone.height).toBeGreaterThanOrEqual(50);
      expect(icone.width).toBeGreaterThanOrEqual(24);
    }
  }
}

// La coche suivante doit rester sous le pointeur, y compris si le compteur change de largeur.
async function verifierSuperposition(page) {
  const fils = page.locator("main li:has([data-fil])");
  const cases = fils.locator("label");
  const barre = page.getByRole("toolbar", { name: "Actions sur la sélection" });
  const positions = () =>
    fils.evaluateAll((elements) =>
      elements.slice(0, 3).map((el) => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return [x, y, width, height];
      }),
    );
  await cases.nth(1).waitFor();
  await page.evaluate(() => document.fonts.ready);
  const avant = await positions();
  await expect(barre).toHaveCount(0);
  for (const rang of [0, 1, 0]) {
    await cases.nth(rang).click();
    await expect(barre).toBeVisible();
    expect(await positions()).toEqual(avant);
  }
  await verifierCommandes(page, barre, avant[0][1]);
  const resume = await barre.locator("..").boundingBox();
  expect(resume.y + resume.height).toBeLessThanOrEqual(avant[0][1] + 1);
  const plus = barre.getByRole("button", { name: "Plus", exact: true });
  if (await plus.count()) {
    await plus.click();
    await expect(barre.getByRole("button", { name: "Déplacer", exact: true })).toBeInViewport();
    await expect(barre.getByRole("button", { name: /Archiv/ })).toHaveCount(0);
    expect(await positions()).toEqual(avant);
    await page.keyboard.press("Escape");
    await expect(plus).toBeFocused();
  }
  await barre.getByRole("button", { name: "Fermer la sélection" }).click();
  await expect(barre).toHaveCount(0);
  expect(await positions()).toEqual(avant);
}

for (const [largeur, hauteur] of [
  [1440, 900],
  [880, 820],
  [390, 844],
  [320, 760],
]) {
  test(`en ${largeur} × ${hauteur}, la barre de la sélection reste à portée pendant le défilement`, async ({
    browser,
    banc,
  }) => {
    const page = await browser.newPage({ viewport: { width: largeur, height: hauteur } });
    await connecter(page, banc.base, alice, secret);
    const barre = page.getByRole("toolbar", { name: "Actions sur la sélection" });
    await verifierSuperposition(page);
    await page.locator("main li:has([data-fil]) label").first().click();
    await expect(barre).toBeVisible();
    // Au bout de la liste, la barre est toujours dans l’écran, en haut.
    await page.locator("main").evaluate((zone) => zone.scrollTo(0, zone.scrollHeight));
    await page.locator("main [data-fil]").last().scrollIntoViewIfNeeded();
    const boite = await barre.boundingBox();
    expect(boite.y).toBeGreaterThanOrEqual(0);
    expect(boite.y + boite.height).toBeLessThan(hauteur / 3);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    ).toBe(true);
    // Échap la referme, avec la sélection.
    const dernier = page.locator("main [data-fil]").last();
    const avant = await dernier.boundingBox();
    await page.keyboard.press("Escape");
    await expect(barre).toHaveCount(0);
    expect(await dernier.boundingBox()).toEqual(avant);
    await page.close();
  });
}

test("sur tablette, les actions restent dans la liste après la fin du guide", async ({ page, banc }) => {
  await page.setViewportSize({ width: 768, height: 900 });
  await page.route("**/api/v1/training", (route) => route.fulfill({ json: { terminee: true } }));
  await connecter(page, banc.base, alice, secret);
  await expect(page.getByRole("link", { name: "Guide du tri" })).toHaveCount(0);
  await verifierSuperposition(page);
});

test("en Réception réunie, la sélection laisse les fils en place avec le guide et la lettre de Pli", async ({ page, banc }) => {
  await connecter(page, banc.base, alice, secret);
  const ajout = await page.request.post(new URL("/api/v1/accounts", banc.base).href, {
    data: { address: "bob@recette.test", password: "bob-test" },
  });
  expect(ajout.ok()).toBe(true);
  await page.reload();
  await expect(page.getByText("2 boîtes réunies")).toBeVisible();
  await expect(page.locator("main [data-lettre=recyclage]")).toHaveCount(1);
  await expect(page.getByRole("link", { name: "Guide du tri" })).toBeVisible();
  for (const [width, height] of [[1081, 989], [892, 790], [390, 844], [320, 760]]) {
    await page.setViewportSize({ width, height });
    await verifierSuperposition(page);
  }
});
