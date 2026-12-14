// Gestes communs aux sondes de « Mes fichiers » : boîtes jetables, session, onglet, import
// par le bouton de la page et lecture d’un dossier par l’API.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { connecter } from "./navigateur.mjs";

const outil = fileURLToPath(new URL("./mes-fichiers.py", import.meta.url));
export const banc = (...args) =>
  JSON.parse(execFileSync("python3", ["-B", outil, ...args], { encoding: "utf8" }));
export const empreinte = (octets) => createHash("sha256").update(octets).digest("hex");

/** Session de la boîte dans un contexte neuf, qui accepte les téléchargements. */
export async function entrer(navigateur, base, adresse) {
  const contexte = await navigateur.newContext({
    acceptDownloads: true,
    viewport: { width: 1280, height: 900 },
  });
  contexte.setDefaultTimeout(15000);
  const page = await contexte.newPage();
  await connecter(page, base, adresse, adresse);
  return page;
}

/** Ouvre l’onglet « Mes fichiers » de la page Fichiers. */
export async function mesFichiers(page, base) {
  await page.goto(new URL("/fichiers/mes-fichiers", base).href);
  await page.getByRole("navigation", { name: "Chemin du dossier" }).waitFor();
}

/** Contenu d’un dossier, avec l’espace du compte, lu par l’API. */
export async function lire(page, base, dossier) {
  const suite = dossier ? `?dossier=${encodeURIComponent(dossier)}` : "";
  const reponse = await page.request.get(new URL(`/api/v1/files${suite}`, base).href);
  return reponse.json();
}

/** Importe des fichiers par le bouton « Importer des fichiers » et attend leur annonce. */
export async function importer(page, fichiers) {
  for (const fichier of fichiers) {
    const [choix] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.getByRole("button", { name: "Importer des fichiers" }).click(),
    ]);
    await choix.setFiles([fichier]);
    await page.getByText(`Importé : ${fichier.name}`, { exact: true }).waitFor();
  }
}

/** Les lettres que la boîte a reçues, une fois qu’il y en a au moins `nombre`. */
export async function recues(adresse, nombre) {
  const fin = Date.now() + 15000;
  let lettres = [];
  while (Date.now() < fin) {
    lettres = banc("recues", adresse);
    if (lettres.length >= nombre) return lettres;
    await pause(200);
  }
  throw new Error(`Lettres attendues : ${JSON.stringify(lettres)}`);
}
