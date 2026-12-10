// Aides des sondes de recherche : appels à l’API avec la session de la page.
import { setTimeout as pause } from "node:timers/promises";

const api = (base, chemin) => new URL(`/api/v1${chemin}`, base).href;

/** Recherche de la session de la page, qui doit aboutir. */
export async function chercher(page, base, parametres) {
  const reponse = await page.request.get(
    api(base, `/search?${new URLSearchParams(parametres)}`),
  );
  if (!reponse.ok())
    throw new Error(`Recherche ${JSON.stringify(parametres)} : ${reponse.status()}`);
  return reponse.json();
}

/** Attend que l’import ait indexé au moins `nombre` lettres de ce mot, partout. */
export async function attendreRapports(page, base, mot, nombre) {
  for (let essai = 0; essai < 150; essai += 1) {
    const { resultats } = await chercher(page, base, { requete: mot, perimetre: "tout" });
    if (resultats.length >= nombre) return;
    await pause(100);
  }
  throw new Error(`Les lettres « ${mot} » n’arrivent pas dans l’index.`);
}

/** Identifiant de chaque dossier du compte, par chemin. */
export async function dossiers(page, base) {
  const reponse = await page.request.get(api(base, "/folders"));
  if (!reponse.ok()) throw new Error(`Dossiers : ${reponse.status()}`);
  const { folders } = await reponse.json();
  return Object.fromEntries(folders.map((dossier) => [dossier.path, dossier.id]));
}
