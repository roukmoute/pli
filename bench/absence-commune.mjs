// Gestes communs aux sondes de la carte « Régler l’absence et la redirection » : une boîte
// jetable, le jeton confié depuis l’écran Règles, l’écran « Absence et redirection » et les
// lectures de la fausse API, faites par ses routes documentées.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

export const base = process.argv[2];
const fausse = process.env.PLI_FAUSSE_API;
assert(fausse, "La recette sert une fausse API Infomaniak dans PLI_FAUSSE_API.");
// Le seul jeton et le seul Service Mail que connaît la fausse API de la recette.
const JETON = "jeton-api-fictif-recette";
const HEBERGEMENT = 4242;
const entetes = { Authorization: `Bearer ${JETON}`, "Content-Type": "application/json" };

/** Une boîte jetable du banc. */
export const boite = execFileSync(
  "python3",
  ["-B", fileURLToPath(new URL("./regles.py", import.meta.url)), "boite"],
  { encoding: "utf8" },
).trim();
const nom = encodeURIComponent(boite.split("@")[0]);

/** Une lecture de la boîte chez l’hébergeur : sa donnée. */
export async function chezHebergeur(suite) {
  const url = new URL(`/1/mail_hostings/${HEBERGEMENT}/mailboxes/${nom}${suite}`, fausse);
  const reponse = await fetch(url, { headers: entetes });
  assert.equal(reponse.status, 200);
  return (await reponse.json()).data;
}

/** Retire ou rend un droit chez l’hébergeur. */
export async function piloter(droit, accorde) {
  const reponse = await fetch(new URL(`/pilotage/${droit}`, fausse), {
    method: "PUT",
    headers: entetes,
    body: JSON.stringify({ accorde }),
  });
  assert.equal(reponse.status, 204);
}

/** Attend qu’une lecture rende vrai. */
export async function attendre(lire, delai = 15000) {
  const fin = Date.now() + delai;
  while (Date.now() < fin) {
    if (await lire()) return true;
    await pause(100);
  }
  return false;
}

/**
 * Connecte la boîte, confie le jeton depuis l’écran Règles, puis ouvre « Absence et
 * redirection » par le menu de l’avatar. Rend la page et ses deux sections.
 */
export async function ouvrirAbsence(navigateur) {
  const page = await navigateur.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(15000);
  await connecter(page, base, boite, boite, true);
  const menu = async (lien) => {
    await page.locator('header a[href="/compte"]').filter({ hasText: boite }).click();
    await page.getByRole("link", { name: lien, exact: true }).click();
    await page.getByRole("heading", { name: lien, level: 1 }).waitFor();
  };
  await menu("Règles");
  const formulaire = page.getByRole("form", { name: "Jeton d’API Infomaniak" });
  await formulaire.getByLabel("Jeton d’API", { exact: true }).fill(JETON);
  await formulaire.getByLabel("Identifiant du Service Mail").fill(String(HEBERGEMENT));
  await formulaire.getByRole("button", { name: "Enregistrer le jeton" }).click();
  await page.getByText("Aucune règle chez Infomaniak pour cette boîte.").waitFor();
  await menu("Absence et redirection");
  return {
    page,
    reponse: page.getByRole("region", { name: "Réponse d’absence" }),
    redirection: page.getByRole("region", { name: "Redirection" }),
  };
}

export { ouvrirNavigateur };
