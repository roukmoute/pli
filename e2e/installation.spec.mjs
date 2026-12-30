import { expect, test } from "./instance.mjs";
import { alice, secret } from "./banc.mjs";

test.use({ vierge: true, ignoreHTTPSErrors: true });

async function configurer(page, nom, adresse, motDePasse) {
  const bouton = (name) => page.getByRole("button", { name, exact: true });
  await bouton("Commencer").click();
  await bouton("Suivant").click();
  await expect(page.getByRole("alert")).toHaveText("Indiquez votre nom.");
  await page.getByLabel("Pour commencer, quel est votre nom ?").fill(nom);
  await bouton("Suivant").click();
  if (adresse) {
    await page.getByLabel("Quelle est votre adresse mail ?").fill(adresse);
    await bouton("Suivant").click();
  }
  await page.getByLabel("Serveur IMAP").fill("127.0.0.1");
  await page.getByLabel("Port", { exact: true }).fill(process.env.PLI_BENCH_IMAPS_PORT);
  await page.getByLabel("Mot de passe de la boîte").fill(motDePasse);
  await bouton("Suivant").click();
  await page.getByLabel("Serveur SMTP").fill("127.0.0.1");
  await page.getByLabel("Port", { exact: true }).fill(process.env.PLI_BENCH_SMTPS_PORT);
  if (adresse) {
    await page.getByRole("checkbox").uncheck();
    await page.getByLabel("Identifiant SMTP").fill("bob@recette.test");
    await page.getByLabel("Mot de passe SMTP").fill("invalide");
    await bouton("Vérifier et ouvrir Pli").click();
    await expect(page.getByRole("alert")).toContainText("Connexion SMTP impossible");
    await page.getByLabel("Mot de passe SMTP").fill("bob-test");
  }
  await bouton("Vérifier et ouvrir Pli").click();
  await expect(page.getByRole("heading", { name: "Votre boîte est prête !" })).toBeVisible();
  await expect(page.getByText(adresse ?? "bob@recette.test", { exact: true })).toBeVisible();
  await bouton("Passer la visite").click();
  await expect(page.getByRole("heading", { name: "Réception", exact: true })).toBeVisible();
}

test("première installation sans secrets fournis, invitation et espaces privés", async ({ instance, page, browser }) => {
  const { base } = instance;
  const bob = "bob@recette.test";
  await page.goto(base);
  await configurer(page, "Alice", alice, secret);
  await page.goto(base + "/compte");
  await page.getByRole("button", { name: "Inviter une personne" }).click();
  await page.getByLabel("Adresse de la personne à inviter").fill(bob);
  await page.getByRole("button", { name: "Créer le lien" }).click();
  const url = await page.getByLabel("Lien d’invitation").inputValue();
  const autre = await browser.newPage({ ignoreHTTPSErrors: true });
  try {
    await autre.goto(url);
    await expect(autre.getByText(bob, { exact: true })).toBeVisible();
    await configurer(autre, "Bob", null, "bob-test");
    await autre.goto(base + "/compte");
    await expect(autre.getByRole("button", { name: bob, exact: true })).toBeVisible();
    await expect(autre.getByRole("button", { name: "Inviter une personne" })).toHaveCount(0);
    const comptes = async (p) => (await p.request.get(base + "/api/v1/accounts")).json();
    expect((await comptes(page)).boites.map(b => b.adresse)).toEqual([alice]);
    expect((await comptes(autre)).boites.map(b => b.adresse)).toEqual([bob]);
    await autre.context().clearCookies();
    await autre.goto(url);
    await expect(autre.getByRole("alert")).toContainText("déjà été utilisé");
    await autre.goto(base);
    await autre.getByLabel("Adresse de messagerie").fill(bob);
    await autre.getByLabel("Secret de messagerie").fill("bob-test");
    await autre.getByRole("button", { name: "Se connecter", exact: true }).click();
    await expect(autre.getByRole("heading", { name: "Réception", exact: true })).toBeVisible();
  } finally {
    await autre.close();
  }
});
