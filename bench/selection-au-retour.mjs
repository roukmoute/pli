// Sonde d’acceptation de la carte « Garder la sélection au retour d’un fil ouvert par
// erreur » : dans la Réception réunie de deux boîtes, deux fils cochés le restent après
// l’ouverture d’un fil, au retour par le navigateur comme par « Retour », et même après un
// fil de l’autre boîte, ouvert par une nouvelle page. Une action groupée vide ensuite la
// sélection.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const sonde = fileURLToPath(new URL("./reception-unifiee.py", import.meta.url));
const [alice, bob] = JSON.parse(
  execFileSync("python3", ["-B", sonde, "preparer"], { encoding: "utf8" }),
);
const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(15000);
  const api = (chemin) => new URL("/api/v1" + chemin, base).href;
  const ligne = (objet) => page.locator("main [data-fil]", { hasText: objet });
  const fil = (objet) => page.getByRole("heading", { name: objet, level: 1 });
  await connecter(page, base, alice, alice);
  await ligne("Dossier bleu").waitFor();
  const a = (await (await page.request.get(api("/session"))).json()).account_id;
  const rattachement = await page.request.post(api("/accounts"), {
    data: { address: bob, password: bob },
  });
  assert.equal(rattachement.status(), 200);
  await page.goto(new URL("/reception?boite=" + a, base).href);
  for (const objet of ["Dossier bleu", "Dossier vert"]) await ligne(objet).waitFor();
  const cases = page.locator("main li:has([data-fil]) input[type=checkbox]");
  const cochees = () => cases.evaluateAll((liste) => liste.filter((c) => c.checked).length);
  // La sélection revient avec la liste, après le premier rendu de ses fils.
  const retrouvees = async () => {
    await ligne("Dossier vert").waitFor();
    await page.waitForFunction(
      () =>
        document.querySelectorAll("main li:has([data-fil]) input[type=checkbox]:checked")
          .length > 0,
      null,
      { timeout: 5000 },
    ).catch(() => {});
    return cochees();
  };
  for (const objet of ["Dossier bleu", "Dossier vert"])
    await page
      .locator("main li")
      .filter({ has: page.locator("[data-fil]", { hasText: objet }) })
      .locator("label")
      .click();
  const avant = await cochees();

  // Un clic de trop ouvre un fil de la même boîte ; le navigateur ramène à la liste.
  await ligne("Dossier bleu").click();
  await fil("Dossier bleu").waitFor();
  await page.goBack();
  const precedente = await retrouvees();
  // Le même faux pas, puis « Retour » dans le fil.
  await ligne("Dossier bleu").click();
  await fil("Dossier bleu").waitFor();
  await page.getByRole("button", { name: "Retour · Réception", exact: true }).click();
  const retour = await retrouvees();
  // Un fil de l’autre boîte s’ouvre par une nouvelle page ; le retour aussi.
  await ligne("Dossier vert").click();
  await fil("Dossier vert").waitFor();
  await page.goBack();
  const autreBoite = await retrouvees();

  // Le retour immédiat peut précéder la confirmation de lecture de l’autre boîte.
  // Dans les deux cas, la commande de lecture proposée vide la sélection.
  await page.getByRole("button", { name: /^Marquer comme (non )?lu$/ }).first().click();
  await page.waitForFunction(
    () => !document.querySelector("main li:has([data-fil]) input[type=checkbox]:checked"),
  );
  const apres = await cochees();
  console.log(JSON.stringify({ avant, precedente, retour, autreBoite, apres }));
} finally {
  await navigateur.close();
}
