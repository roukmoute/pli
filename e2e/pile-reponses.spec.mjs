import { entrer, expect, test } from "./instance.mjs";
import { api, banc, empiler, repondreEnsemble } from "../bench/suite.mjs";

async function pile(page, instance) {
  page.setDefaultTimeout(8500);
  const { adresse, lettres } = banc("preparer", "lea", "noa", "bob");
  await entrer(page, instance.direct, adresse);
  await empiler(page);
  await page.goto(instance.direct + "/repondre-plus-tard");
  await expect(page.getByRole("article")).toHaveCount(3);
  return lettres;
}

test("les réponses en regard gardent leur fil et leur brouillon", async ({
  page,
  instance,
}) => {
  const lettres = await pile(page, instance);
  const cartes = page.getByRole("article");
  const premiere = cartes.first();
  const objet = await premiere.getByRole("heading").innerText();
  const cible = lettres[objet];
  const zone = premiere.getByRole("textbox");
  await expect(zone).toBeVisible();
  expect((await api(page).lire("/drafts")).brouillons).toHaveLength(0);
  await zone.fill("D’accord pour demain.");
  await expect(premiere.getByRole("button", { name: "Envoyer" })).toBeEnabled();
  await expect
    .poll(async () => (await api(page).lire("/drafts")).brouillons[0]?.extrait)
    .toContain("D’accord");
  await page.reload();
  await expect(zone).toContainText("D’accord");
  await premiere.getByRole("button", { name: "Envoyer" }).click();
  await expect
    .poll(() => banc("recus", cible.correspondant))
    .toMatchObject([{ en_reponse_a: cible.message_id }]);
  await expect.poll(async () => (await api(page).fils("repondre_plus_tard")).length).toBe(2);
});

test("une réponse commune envoie une lettre par fil retenu", async ({ page, instance }) => {
  const lettres = await pile(page, instance);
  expect(await repondreEnsemble(page, lettres)).toEqual({
    cartes: 3,
    vides: 0,
    recus: 2,
    separes: 2,
    ecartes: 1,
  });
});

test("la pile réunie répond depuis la boîte qui a reçu chaque lettre", async ({
  page,
  instance,
}) => {
  const a = banc("preparer", "lea", "noa", "bob");
  const b = banc("preparer", "zoe", "kim", "sam");
  await entrer(page, instance.direct, a.adresse);
  await empiler(page);
  const ajout = await page.request.post(instance.direct + "/api/v1/accounts", {
    data: { address: b.adresse, password: b.adresse },
  });
  expect(ajout.ok()).toBe(true);
  const { boites } = await api(page).lire("/accounts");
  const id = boites.find((boite) => boite.adresse === b.adresse).id;
  await empiler(page, { "X-Pli-Compte": String(id) });
  await page.goto(instance.direct + "/repondre-plus-tard");
  const cartes = page.getByRole("article");
  await expect(cartes).toHaveCount(6);
  for (const width of [390, 320, 1257]) {
    await page.setViewportSize({ width, height: 900 });
    await expect
      .poll(() => page.locator("main").evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBe(0);
  }
  await page.getByRole("link", { name: /même réponse/ }).click();
  await expect(page.getByRole("button", { name: "Écarter" })).toHaveCount(6);
  for (const nom of ["Le plan", "La sortie"]) {
    const retirer = page
      .getByRole("listitem")
      .filter({ hasText: nom })
      .getByRole("button", { name: "Écarter" });
    await retirer.first().click();
    await retirer.click();
  }
  await page.getByRole("textbox", { name: "Votre réponse" }).fill("Devis reçu.");
  await page.getByRole("button", { name: "Envoyer à tous" }).click();
  for (const compte of [a, b]) {
    const cible = compte.lettres["Le devis"];
    await expect
      .poll(() => banc("recus", cible.correspondant))
      .toMatchObject([
        {
          expediteur: compte.adresse,
          destinataires: [cible.correspondant],
          en_reponse_a: cible.message_id,
        },
      ]);
  }
});

test("la pile reste au pied de la Réception réunie sans déplacer le courrier", async ({
  page,
  instance,
}) => {
  page.setDefaultTimeout(10000);
  const a = banc("preparer", "lea", "noa", "bob");
  const b = banc("preparer", "zoe", "kim", "sam");
  await entrer(page, instance.direct, a.adresse);
  const ajout = await page.request.post(instance.direct + "/api/v1/accounts", {
    data: { address: b.adresse, password: b.adresse },
  });
  expect(ajout.ok()).toBe(true);
  const { boites } = await api(page).lire("/accounts");
  const id = boites.find((boite) => boite.adresse === b.adresse).id;
  await empiler(page, { "X-Pli-Compte": String(id) });
  await page.setViewportSize({ width: 1100, height: 630 });
  await page.goto(instance.direct + "/reception");
  const lignes = page.locator("main [data-fil]");
  const plan = lignes.filter({ hasText: "Le plan" });
  await expect(plan).toHaveCount(1);
  await expect(plan).toContainText("Lea");
  const position = await plan.boundingBox();
  const pile = page.getByRole("complementary", { name: "Répondre plus tard" });
  const ouvrir = pile.getByRole("button", { name: "Répondre plus tard 3" });
  await expect(ouvrir).toHaveAttribute("aria-expanded", "false");
  await ouvrir.hover();
  await expect(ouvrir).toHaveAttribute("aria-expanded", "true");
  await expect(pile.getByRole("button")).toHaveCount(4);
  expect(await plan.boundingBox()).toEqual(position);
  expect(await pile.evaluate((e) => e.getBoundingClientRect().bottom)).toBeCloseTo(630);
  await pile.getByRole("button", { name: /Le plan/ }).click();
  await expect(page.getByRole("heading", { name: "Le plan", exact: true })).toBeVisible();
  await expect(page.locator("main")).toContainText("Zoe");
  await page.getByRole("button", { name: /Retour/ }).click();
  await expect(ouvrir).toBeVisible();
  await page.getByRole("checkbox", { name: "Sélectionner Le plan", exact: true }).check();
  await page.getByRole("button", { name: "Répondre plus tard", exact: true }).click();
  await expect(plan).toHaveCount(0);
  await expect(pile.getByRole("button", { name: "Répondre plus tard 4" })).toBeVisible();
  await page.reload();
  await expect(pile.getByRole("button", { name: "Répondre plus tard 4" })).toBeVisible();
  await expect(plan).toHaveCount(0);
  await pile.hover();
  await pile.getByRole("link", { name: "Ouvrir la pile" }).click();
  await expect(page.getByRole("article")).toHaveCount(4);
});

test.describe("pile au toucher", () => {
  test.use({ viewport: { width: 320, height: 680 }, hasTouch: true });
  test("déplie au premier geste et referme en touchant ailleurs", async ({
    page,
    instance,
  }) => {
    const { adresse } = banc("preparer", "lea", "noa", "bob");
    await entrer(page, instance.direct, adresse);
    await empiler(page);
    await page.goto(instance.direct + "/reception");
    const pile = page.getByRole("complementary", { name: "Répondre plus tard" });
    const ouvrir = pile.getByRole("button", { name: "Répondre plus tard 3" });
    await ouvrir.tap();
    await expect(pile.getByRole("link")).toHaveCount(4);
    expect(await page.locator("main").evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
    await page.getByRole("heading", { name: "Réception", exact: true }).tap();
    await expect(ouvrir).toHaveAttribute("aria-expanded", "false");
    await ouvrir.tap();
    await pile.getByRole("link", { name: "Ouvrir la pile" }).tap();
    await expect(page.getByRole("article")).toHaveCount(3);
  });
});
