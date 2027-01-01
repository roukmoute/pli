import { entrer, expect, test } from "./instance.mjs";
import { banc } from "../bench/suite.mjs";

test("la fiche d’une adresse garde les échanges de la bonne boîte", async ({
  page,
  instance,
}) => {
  const { adresse, lettres } = banc("preparer", "lea", "noa", "bob");
  const auteur = lettres["Le plan"].correspondant;
  await entrer(page, instance.direct, adresse);
  await page
    .locator("main [data-fil]")
    .filter({ hasText: "Le plan" })
    .first()
    .click();
  const lien = page.getByRole("link", { name: /Lea.*@recette/ });
  await lien.click();
  const titre = (name) => page.getByRole("heading", { name, exact: true });
  const bouton = (name) => page.getByRole("button", { name, exact: true });
  await expect(titre("Lea")).toBeVisible();
  await expect(page.getByRole("link", { name: /Le plan/ })).toBeVisible();
  await expect(page.getByText("Le devis")).toHaveCount(0);
  await bouton("Classer sous…").click();
  const etiquette = page.getByLabel("Nouvelle étiquette");
  await etiquette.fill("Atelier");
  await etiquette.press("Enter");
  await expect(bouton("Atelier")).toBeVisible();
  await bouton("Ajouter une note").click();
  await page
    .getByRole("textbox", { name: "Note privée" })
    .fill("Rendez-vous au printemps.");
  await bouton("Enregistrer la note").click();
  await expect(bouton("Modifier la note")).toBeVisible();
  await bouton("Modifier la fiche").click();
  await page.getByLabel("Nom", { exact: true }).fill("Léa Martin");
  await bouton("Enregistrer les modifications").click();
  await expect(titre("Léa Martin")).toBeVisible();
  await page.reload();
  await expect(titre("Léa Martin")).toBeVisible();
  await expect(page.getByText("Rendez-vous au printemps.")).toBeVisible();
  await expect(bouton("Atelier")).toBeVisible();
  await bouton("Régler le recyclage").click();
  await expect(bouton("90 jours")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(bouton("90 jours")).toHaveCount(0);
  const ecrire = bouton("Écrire");
  const filtre = page.getByRole("combobox", { name: "Filtrer les échanges" });
  for (const commande of [filtre, ecrire]) {
    await commande.hover();
    await expect(commande).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  }
  const { trait, espace } = await ecrire.evaluate((bouton) => {
    const ruban = bouton.parentElement;
    const filtre = ruban.querySelector("select");
    return {
      trait: parseFloat(getComputedStyle(ruban, "::before").width),
      espace: bouton.getBoundingClientRect().left - filtre.getBoundingClientRect().right,
    };
  });
  expect(trait, "Le séparateur tient entre le filtre et Écrire").toBeLessThanOrEqual(espace);
  await ecrire.click();
  await expect(page).toHaveURL(/\/ecrire\//);
  await expect(page.locator(`main button[title*="${auteur}"]`)).toHaveText(
    "Léa Martin",
  );
});

test("la Réception unifiée ouvre la fiche dans la boîte du fil et le retour retrouve le mail", async ({
  page,
  instance,
}) => {
  const premiere = banc("preparer", "lea", "noa", "bob");
  const seconde = banc("preparer", "zoe", "kim", "sam");
  await entrer(page, instance.direct, premiere.adresse);
  const ajout = await page.request.post(instance.direct + "/api/v1/accounts", {
    data: { address: seconde.adresse, password: seconde.adresse },
  });
  expect(ajout.ok()).toBe(true);
  await page.goto(instance.direct + "/reception");
  await page
    .locator("main [data-fil]")
    .filter({ hasText: "Zoe" })
    .first()
    .click();
  const auteur = page.getByRole("link", { name: /Zoe.*@recette/ });
  await auteur.click();
  const titre = page.getByRole("heading", { level: 1, name: "Zoe" });
  await expect(titre).toBeVisible();
  await expect(page.getByRole("link", { name: /Le plan/ })).toHaveCount(1);
  for (const width of [320, 390, 1257]) {
    await page.setViewportSize({ width, height: 800 });
    await page.getByRole("button", { name: "Régler le recyclage" }).click();
    await expect(
      page.getByRole("button", { name: "90 jours" }),
    ).toBeInViewport();
    await expect
      .poll(() =>
        page.locator("main").evaluate((el) => el.scrollWidth - el.clientWidth),
      )
      .toBe(0);
    await page.keyboard.press("Escape");
  }
  await page.getByRole("button", { name: "Retour", exact: true }).click();
  await expect(auteur).toBeVisible();
  await page
    .locator("main")
    .getByRole("link", { name: seconde.adresse })
    .click();
  await expect(page.getByRole("link", { name: /Le devis/ })).toBeVisible();
  await expect(page.getByRole("link", { name: /La sortie/ })).toBeVisible();
});
