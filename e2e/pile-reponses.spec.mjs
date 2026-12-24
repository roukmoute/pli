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
