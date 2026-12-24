import { expect } from "@playwright/test";
import { connecter } from "../bench/navigateur.mjs";
import { alice, livrer, secret, test } from "./banc.mjs";

// L’en-tête de la liste ne prend plus le premier écran : le courrier se voit dès l’ouverture.
// On mesure un fil réel, même quand le guide du tri et la lettre de Pli sont présents.
for (const [largeur, hauteur] of [
  [1440, 900],
  [390, 844],
]) {
  test(`en ${largeur} × ${hauteur}, la Réception montre son premier fil dans le premier tiers de l’écran`, async ({
    browser,
    banc,
  }) => {
    const page = await browser.newPage({ viewport: { width: largeur, height: hauteur } });
    // L’invitation à la formation arrive séparément. La liste ne doit pas sauter à son arrivée.
    const invitation = Promise.withResolvers();
    await page.route("**/api/v1/training", async (route) => {
      await invitation.promise;
      await route.continue();
    });
    await connecter(page, banc.base, alice, secret);
    const premier = page.locator("main [data-fil]").first();
    await premier.waitFor();
    await page.evaluate(() => document.fonts.ready);
    const avant = (await premier.boundingBox()).y;
    invitation.resolve();
    await page.locator('main a[href="/formation"]').waitFor();
    const apres = (await premier.boundingBox()).y;
    expect(avant).toBeLessThan(hauteur / 3);
    expect(apres).toBe(avant);
    await page.close();
  });
}

test("trois boîtes partagent un seul rappel de tri et laissent de la place aux fils", async ({
  page,
  banc,
}) => {
  await connecter(page, banc.base, alice, secret);
  for (const nom of ["bob", "carol"]) {
    const ajout = await page.request.post(new URL("/api/v1/accounts", banc.base).href, {
      data: { address: nom + "@recette.test", password: nom + "-test" },
    });
    expect(ajout.ok()).toBe(true);
  }
  await page.reload();
  await expect(page.getByText("3 boîtes réunies")).toBeVisible();
  await livrer("tri-reuni");
  const tri = page.locator("main summary", { hasText: "Nouveaux expéditeurs" });
  await expect(tri.locator("strong")).toHaveText("3");
  await expect(page.locator("main [data-lettre=recyclage]")).toHaveCount(1);
  await expect(page.getByRole("link", { name: "Guide du tri" })).toBeVisible();
  for (const [width, height] of [[1081, 989], [880, 820], [390, 844], [320, 760]]) {
    await page.setViewportSize({ width, height });
    const section = page.locator("main [data-section]").first();
    const fil = section.locator("[data-fil]").first();
    await expect(fil).toBeVisible();
    expect((await section.boundingBox()).width).toBeGreaterThan(width * 0.9);
    expect((await fil.boundingBox()).y).toBeLessThan(width > 640 ? 250 : height / 2);
    const titre = await page.locator("main h1").boundingBox();
    const rappel = await tri.boundingBox();
    expect(titre.x + titre.width / 2).toBeCloseTo(width / 2, 0);
    if (width > 640) expect(rappel.y + rappel.height).toBeLessThanOrEqual(titre.y);
    else expect(titre.y + titre.height).toBeLessThanOrEqual(rappel.y);
    await tri.click();
    const choix = page.locator("main details[open] button");
    await expect(choix).toHaveCount(3);
    await expect(choix.filter({ hasText: "bob@recette.test" })).toBeVisible();
    expect(await page.locator("main").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.keyboard.press("Escape");
    await expect(tri).toBeFocused();
  }
});
