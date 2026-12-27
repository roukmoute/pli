import { connecter, ouvrirNavigateur } from "./navigateur.mjs";
import { api, banc } from "./suite.mjs";

const { adresse } = banc("preparer", "lea", "noa", "bob");
const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage();
  const bouton = (name) => page.getByRole("button", { name, exact: true });
  await connecter(page, process.argv[2], adresse, adresse);
  await page
    .locator("main [data-fil]")
    .filter({ hasText: "Le plan" })
    .first()
    .click();
  await page.getByRole("link", { name: /Lea.*@recette/ }).click();
  await page.getByRole("link", { name: /Le plan/ }).waitFor();
  const echanges = await page.locator('main a[href^="/fil/"]').count();
  await bouton("Modifier la fiche").click();
  await page.getByLabel("Nom", { exact: true }).fill("Léa Martin");
  await bouton("Enregistrer les modifications").click();
  await bouton("Choisir la destination").click();
  await bouton("Flux").click();
  await bouton("Dans le Flux").waitFor();
  await page.reload();
  await bouton("Dans le Flux").waitFor();
  const noms = await page
    .getByRole("heading", { name: "Léa Martin", exact: true })
    .count();
  const service = api(page);
  const classes = (await service.fils("flux")).filter(
    (f) => f.objet === "Le plan",
  ).length;
  const intacts = (await service.fils("reception")).filter(
    (f) => f.objet !== "Le plan",
  ).length;
  process.stdout.write(JSON.stringify({ echanges, noms, classes, intacts }));
} finally {
  await navigateur.close();
}
