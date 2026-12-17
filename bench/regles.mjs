// Sonde d’acceptation de la carte « Gérer les règles de tri par l’API Infomaniak » : sans
// jeton, l’écran Règles dit où le renseigner ; une fois le jeton confié, il crée deux règles,
// les réordonne et en désactive une, et l’ordre et l’état relus concordent avec la fausse API.
// Un refus de droits nomme le droit à demander, et l’écran montre alors l’état relu chez
// l’hébergeur, qui a changé entre-temps. Rouverte, la page concorde encore avec lui.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const fausse = process.env.PLI_FAUSSE_API;
assert(fausse, "La recette sert une fausse API Infomaniak dans PLI_FAUSSE_API.");
// Le seul jeton et le seul Service Mail que connaît la fausse API de la recette.
const JETON = "jeton-api-fictif-recette";
const HEBERGEMENT = 4242;
const banc = (...args) =>
  execFileSync("python3", ["-B", fileURLToPath(new URL("./regles.py", import.meta.url)), ...args], {
    encoding: "utf8",
  }).trim();
const boite = banc("boite");
const filtres = new URL(
  `/1/mail_hostings/${HEBERGEMENT}/mailboxes/${encodeURIComponent(boite.split("@")[0])}/auth/filters`,
  fausse,
).href;
const entetes = { Authorization: `Bearer ${JETON}`, "Content-Type": "application/json" };

/** Les règles chez l’hébergeur, lues par l’API documentée. */
async function chezHebergeur() {
  const reponse = await fetch(filtres, { headers: entetes });
  assert.equal(reponse.status, 200);
  return (await reponse.json()).data.filters.map((f) => ({ name: f.name, is_enabled: f.is_enabled }));
}
async function attendre(lire, delai = 15000) {
  const fin = Date.now() + delai;
  while (Date.now() < fin) {
    if (await lire()) return;
    await pause(100);
  }
  throw new Error("Condition jamais atteinte.");
}
const memes = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(15000);
  await connecter(page, base, boite, boite, true);
  /** Les règles à l’écran, dans l’ordre, avec l’état de leur case. */
  const ecran = () =>
    page.locator("main ol > li").evaluateAll((items) =>
      items.map((li) => ({
        name: li.querySelector("h2")?.textContent,
        is_enabled: li.querySelector("input[type=checkbox]")?.checked,
      })),
    );

  // Le menu de l’avatar mène aux Règles ; sans jeton, l’écran dit où le renseigner.
  await page.locator('header a[href="/compte"]').filter({ hasText: boite }).click();
  await page.getByRole("link", { name: "Règles", exact: true }).click();
  await page.getByRole("heading", { name: "Règles", level: 1 }).waitFor();
  const formulaire = page.getByRole("form", { name: "Jeton d’API Infomaniak" });
  await formulaire.waitFor();
  const aide = await formulaire.textContent();
  const explique = Number(
    aide.includes("« Jetons d’API » du Manager Infomaniak") &&
      aide.includes("périmètre « mail »") &&
      (await page.getByRole("button", { name: "Nouvelle règle" }).count()) === 0,
  );
  await formulaire.getByLabel("Jeton d’API", { exact: true }).fill(JETON);
  await formulaire.getByLabel("Identifiant du Service Mail").fill(String(HEBERGEMENT));
  await formulaire.getByRole("button", { name: "Enregistrer le jeton" }).click();
  await page.getByText("Aucune règle chez Infomaniak pour cette boîte.").waitFor();

  /** Une règle créée dans l’éditeur : ses conditions, une ou toutes, puis son dossier. */
  async function creer(nom, conditions, dossier, toutes) {
    await page.getByRole("button", { name: "Nouvelle règle", exact: true }).click();
    const editeur = page.getByRole("form", { name: "Nouvelle règle" });
    await editeur.getByLabel("Nom de la règle").fill(nom);
    for (const [rang, [champ, comparaison, valeur]] of conditions.entries()) {
      if (rang > 0) await editeur.getByRole("button", { name: "Ajouter une condition" }).click();
      await editeur.getByRole("combobox", { name: `Champ ${rang + 1}`, exact: true }).selectOption(champ);
      await editeur.getByRole("combobox", { name: `Comparaison ${rang + 1}`, exact: true }).selectOption(comparaison);
      await editeur.getByRole("textbox", { name: `Valeur ${rang + 1}`, exact: true }).fill(valeur);
    }
    if (!toutes) await editeur.getByLabel("Une des conditions").check();
    await editeur.getByRole("combobox", { name: "Dossier 1", exact: true }).selectOption(dossier);
    await editeur.getByRole("button", { name: "Enregistrer la règle" }).click();
    await editeur.waitFor({ state: "detached" });
    await page.getByRole("heading", { name: nom, level: 2 }).waitFor();
  }
  await creer("Factures", [["from", "contains", "facturation-"]], "Factures", true);
  await creer(
    "Lettres",
    [
      ["subject", "contains", "lettre"],
      ["to", "is", boite],
    ],
    "Lettres",
    false,
  );
  const regles = (await ecran()).length;

  // Lettres passe devant Factures, puis Factures se désactive.
  await page.getByRole("button", { name: "Monter « Lettres »" }).click();
  await attendre(async () => memes((await ecran()).map((r) => r.name), ["Lettres", "Factures"]));
  const factures = page
    .locator("main ol > li")
    .filter({ has: page.getByRole("heading", { name: "Factures", exact: true }) });
  await factures.getByRole("checkbox").click();
  await attendre(async () => (await ecran())[1]?.is_enabled === false);
  const releve = await chezHebergeur();
  const affiche = await ecran();
  const ordre = Number(memes(releve.map((r) => r.name), ["Lettres", "Factures"]) && memes(affiche, releve));
  const desactivee = Number(
    memes(releve, [
      { name: "Lettres", is_enabled: true },
      { name: "Factures", is_enabled: false },
    ]) && memes(affiche, releve),
  );

  // Chez l’hébergeur, une règle s’ajoute hors de Pli, puis le droit « Gérer les règles » est
  // retiré : réactiver Factures est refusé, et l’écran montre ce que l’hébergeur a relu.
  const ajout = await fetch(filtres, {
    method: "POST",
    headers: entetes,
    body: JSON.stringify({
      name: "Banque",
      is_enabled: true,
      has_all_of: true,
      conditions: [{ property: "from", operator: "contains", value: "banque@" }],
      actions: [{ type: "move", value: "Factures" }],
    }),
  });
  assert.equal(ajout.status, 201);
  const retrait = await fetch(new URL("/pilotage/droit-regles", fausse).href, {
    method: "PUT",
    headers: entetes,
    body: JSON.stringify({ accorde: false }),
  });
  assert.equal(retrait.status, 204);
  await factures.getByRole("checkbox").click();
  const alerte = page.getByRole("alert");
  await alerte.waitFor();
  const droit = Number((await alerte.textContent()).includes("le droit « Gérer les règles »"));
  // L’explication et l’état relu arrivent ensemble.
  const apresRefus = await ecran();
  const hote = await chezHebergeur();
  const relues = memes(apresRefus, hote) ? apresRefus.length : 0;

  // Rouverte, la page relit l’hébergeur et concorde encore avec lui.
  await page.reload();
  await page.getByRole("heading", { name: "Banque", level: 2 }).waitFor();
  const reouverture = Number(memes(await ecran(), await chezHebergeur()));

  console.log(JSON.stringify({ explique, regles, ordre, desactivee, droit, relues, reouverture }));
} finally {
  await navigateur.close();
}
