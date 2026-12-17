// Gestes communs aux sondes de la carte « Joindre un fichier d’un service connecté » : boîtes
// jetables, session, liaison du kDrive de la fausse API depuis les Réglages, pilotage de ce
// kDrive et contenu attendu de son devis.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { connecter } from "./navigateur.mjs";

export const base = process.argv[2];
const fausse = process.env.PLI_FAUSSE_API;
assert(fausse, "La recette sert une fausse API Infomaniak dans PLI_FAUSSE_API.");
// Le seul jeton et le seul kDrive que connaît la fausse API de la recette.
const JETON = "jeton-api-fictif-recette";
const DRIVE = 777;

const outil = fileURLToPath(new URL("./mes-fichiers.py", import.meta.url));
/** Une boîte jetable, qui a reçu le devis de l’atelier, ou les lettres qu’une boîte a reçues. */
export const banc = (...args) =>
  JSON.parse(execFileSync("python3", ["-B", outil, ...args], { encoding: "utf8" }));
export const empreinte = (octets) => createHash("sha256").update(octets).digest("hex");

/** Le devis du kDrive de la fausse API, octet pour octet. */
export function devisKdrive() {
  const octets = [];
  for (let tour = 0; tour < 12; tour++) for (let o = 0; o < 256; o++) octets.push(o);
  return Buffer.concat([
    Buffer.from("%PDF-1.4\n"),
    Buffer.from(octets),
    Buffer.from("\n%%EOF\n"),
  ]);
}

/** Révoque ou rend le jeton, met en panne ou rétablit le kDrive de la fausse API. */
export async function piloter(corps) {
  const reponse = await fetch(new URL("/pilotage/kdrive", fausse), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(corps),
  });
  assert.equal(reponse.status, 204);
}

/** Session de la boîte dans un contexte neuf. */
export async function entrer(navigateur, adresse) {
  const contexte = await navigateur.newContext({ viewport: { width: 1280, height: 900 } });
  contexte.setDefaultTimeout(15000);
  const page = await contexte.newPage();
  await connecter(page, base, adresse, adresse);
  return page;
}

/** Ouvre les Réglages par le menu de l’avatar ; rend la section kDrive. */
export async function reglages(page, adresse) {
  await page.locator('header a[href="/compte"]').filter({ hasText: adresse }).click();
  await page.getByRole("link", { name: "Réglages", exact: true }).click();
  await page.getByRole("heading", { name: "Réglages", level: 1 }).waitFor();
  return page.getByRole("region", { name: "kDrive" });
}

/** Lie le kDrive de la fausse API depuis les Réglages ; rend la section kDrive. */
export async function lier(page, adresse) {
  const section = await reglages(page, adresse);
  const formulaire = section.getByRole("form", { name: "Lier ce kDrive" });
  await formulaire.getByLabel("Jeton d’API kDrive").fill(JETON);
  await formulaire.getByLabel("Identifiant du kDrive").fill(String(DRIVE));
  await formulaire.getByRole("button", { name: "Lier ce kDrive" }).click();
  await section.getByText("kDrive de la recette", { exact: true }).waitFor();
  return section;
}

/** Ouvre le sélecteur de kDrive de la rédaction ; rend sa boîte de dialogue. */
export async function selecteur(page) {
  // Les pièces de kDrive s’ouvrent depuis « Plus d’options ».
  await page.getByRole("button", { name: "Plus d’options", exact: true }).click();
  await page.getByRole("button", { name: "Joindre depuis kDrive", exact: true }).click();
  const dialogue = page.getByRole("dialog", { name: "Joindre depuis kDrive" });
  await dialogue.waitFor();
  return dialogue;
}
