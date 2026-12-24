// Gestes communs aux sondes de « Répondre à la suite ».
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const fixture = fileURLToPath(new URL("./suite.py", import.meta.url));
export const banc = (...args) =>
  JSON.parse(
    execFileSync("python3", ["-B", fixture, ...args], { encoding: "utf8" }),
  );

export async function attendre(lire, accepte, delai = 30000) {
  const fin = Date.now() + delai;
  let valeur;
  do {
    valeur = await lire();
    if (accepte(valeur)) return valeur;
    await pause(150);
  } while (Date.now() < fin);
  throw new Error("Résultat attendu : " + JSON.stringify(valeur));
}

export function api(page) {
  const route = (chemin) => new URL("/api/v1" + chemin, page.url()).href;
  const lire = async (chemin) => (await page.request.get(route(chemin))).json();
  return {
    lire,
    async fils(vue) {
      const liste = await lire(`/views/${vue}`);
      return [...liste.nouveaux, ...liste.deja_vus];
    },
    async etat(envoi) {
      return (await lire(`/sends/${envoi}`)).etat;
    },
  };
}

/** Met les trois fils de la Réception dans « Répondre plus tard ». */
export async function empiler(page) {
  const serveur = api(page);
  const fils = await attendre(
    () => serveur.fils("reception"),
    (liste) => liste.length === 3,
  );
  const reponse = await page.request.post(
    new URL("/api/v1/operations", page.url()).href,
    {
      data: {
        id: randomUUID(),
        type: "marquer_pile",
        vue: "reception",
        cibles: fils.map((f) => f.id),
        pile: "repondre_plus_tard",
      },
    },
  );
  assert.equal(reponse.status(), 200, await reponse.text());
  await attendre(
    () => serveur.fils("repondre_plus_tard"),
    (liste) => liste.length === 3,
  );
  return fils.map(({ id, objet }) => ({ id, objet }));
}

/** Ouvre la pile depuis le menu, puis « Répondre à la suite » depuis sa page. */
export async function ouvrirSerie(page) {
  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("link", { name: "Répondre plus tard", exact: true })
    .click();
  await page
    .getByRole("heading", { name: "Répondre plus tard", level: 1 })
    .waitFor();
  await page.getByRole("link", { name: "Répondre à la suite" }).click();
  await page
    .getByRole("heading", { name: "Répondre à la suite", level: 1 })
    .waitFor();
}

/** Identifiants des demandes d’envoi, dans l’ordre où le serveur les a prises. */
export function suivreEnvois(page) {
  const envois = [];
  page.on("response", async (reponse) => {
    if (
      reponse.request().method() === "POST" &&
      /\/drafts\/[^/]+\/send$/.test(new URL(reponse.url()).pathname) &&
      reponse.status() === 202
    )
      envois.push((await reponse.json()).id);
  });
  return envois;
}

/** Position annoncée, objet du fil présenté et son article. */
export function serie(page) {
  const article = page.getByRole("article");
  return {
    article,
    position: page.getByRole("status", { name: "Répondre à la suite", exact: true }),
    objet: () => article.getByRole("heading", { level: 2 }).textContent(),
    reponse: article.getByRole("region", { name: "Votre réponse" }),
    commande: (nom) =>
      article.getByRole("button", { name: nom, exact: true }),
  };
}
