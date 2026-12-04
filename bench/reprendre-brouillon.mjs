import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const outil = fileURLToPath(new URL("./brouillons.py", import.meta.url));
const banc = (...args) =>
  execFileSync("python3", ["-B", outil, ...args], { encoding: "utf8" }).trim();
const adresse = banc("--preparer");
const lettres = () =>
  JSON.parse(banc(adresse))
    .map((l) => l.texte.trim())
    .sort();
const navigateur = await ouvrirNavigateur();
const zone = (p) => p.getByRole("textbox", { name: "Contenu du message" });
const statut = (p, nom) => p.getByText(nom, { exact: true }).waitFor();
const depose = (p) => statut(p, "Enregistré dans Brouillons");
const local = (p) => statut(p, "Enregistré sur cet appareil");
try {
  const contexte = await navigateur.newContext();
  contexte.setDefaultTimeout(12000);
  const page = await contexte.newPage();
  await page.goto(new URL("/reception", base).href);
  await page.getByLabel("Adresse de messagerie").fill(adresse);
  await page.getByLabel("Secret de messagerie").fill(adresse);
  await page.getByLabel("Appareil de confiance").check();
  await page.getByRole("button", { name: "Se connecter" }).click();
  await page.getByRole("button", { name: /Fil A/ }).waitFor();
  await page.getByRole("link", { name: "Écrire", exact: true }).click();
  await page.route("**/api/v1/drafts/**", (r) => r.abort());
  await page
    .getByRole("textbox", { name: "Objet", exact: true })
    .fill("Compte rendu");
  await zone(page).fill("Ma première phrase");
  await page.reload();
  await local(page);
  const recharges = Number(
    (await zone(page).innerText()) === "Ma première phrase",
  );

  await contexte.setOffline(true);
  await zone(page).fill("Écrit sans réseau");
  await local(page);
  assert.deepEqual(lettres(), []);
  await page.unroute("**/api/v1/drafts/**");
  await contexte.setOffline(false);
  await depose(page);
  const horsligne = Number(lettres().includes("Écrit sans réseau"));
  // La requête aboutit sur le serveur mais sa réponse se perd. Une nouvelle
  // saisie doit rejoindre le même brouillon, sans créer de conflit artificiel.
  let accuser;
  const perdue = new Promise((resolve) => {
    accuser = resolve;
  });
  const perdre = async (route) => {
    if (route.request().method() !== "PUT") return route.continue();
    const reponse = await route.fetch();
    assert.equal(reponse.status(), 200);
    await route.abort();
    accuser();
  };
  await page.route("**/api/v1/drafts/**", perdre);
  await zone(page).fill("Réponse perdue");
  await perdue;
  await contexte.setOffline(true);
  await zone(page).fill("Dernière correction");
  await local(page);
  await page.unroute("**/api/v1/drafts/**", perdre);
  await contexte.setOffline(false);
  await depose(page);
  assert.deepEqual(lettres(), ["Dernière correction"]);
  const url = page.url();
  await zone(page).focus();
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  const selection = () =>
    page.evaluate(() => [
      document.activeElement?.getAttribute("aria-label"),
      window.getSelection()?.toString(),
      window.getSelection()?.anchorOffset,
      window.getSelection()?.focusOffset,
    ]);
  const avant = await selection();
  assert.equal(avant[1], "De");
  await page.getByRole("button", { name: "Réduire", exact: true }).click();
  await page.getByRole("button", { name: /Fil A/ }).click();
  await page.getByTitle("Contenu du message").waitFor();
  await page.getByRole("button", { name: /Reprendre la rédaction/ }).click();
  await zone(page).waitFor();
  assert.equal(await zone(page).innerText(), "Dernière correction");
  const curseurs = Number(
    JSON.stringify(await selection()) === JSON.stringify(avant),
  );

  const deux = await contexte.newPage();
  await deux.goto(url);
  await depose(deux);
  await zone(deux).waitFor();
  await zone(page).fill("Texte du premier onglet");
  await depose(page);
  await zone(deux).fill("Texte du second onglet");
  await depose(deux);
  await statut(deux, "Version en conflit");
  assert.notEqual(deux.url(), url);
  const versions = lettres().filter((t) =>
    ["Texte du premier onglet", "Texte du second onglet"].includes(t),
  ).length;
  assert.equal(lettres().length, 2);
  await deux.goto(new URL("/brouillons", base).href);
  const liste = deux.getByRole("list", { name: "Brouillons", exact: true });
  await liste.getByText("Version en conflit", { exact: true }).waitFor();
  const conflits = await liste
    .getByText("Version en conflit", { exact: true })
    .count();
  console.log(
    JSON.stringify({ recharges, horsligne, curseurs, versions, conflits }),
  );
} finally {
  await navigateur.close();
}
