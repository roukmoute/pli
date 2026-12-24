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

export function api(page, headers) {
  const route = (chemin) => new URL("/api/v1" + chemin, page.url()).href;
  const lire = async (chemin) => (await page.request.get(route(chemin), { headers })).json();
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
export async function empiler(page, headers) {
  const serveur = api(page, headers);
  const fils = await attendre(
    () => serveur.fils("reception"),
    (liste) => liste.length === 3,
  );
  const reponse = await page.request.post(new URL("/api/v1/operations", page.url()).href, {
    headers,
    data: {
      id: randomUUID(),
      type: "marquer_pile",
      vue: "reception",
      cibles: fils.map((f) => f.id),
      pile: "repondre_plus_tard",
    },
  });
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

/** Exerce les cartes de la pile, puis l’envoi à tous sauf au correspondant du devis. */
export async function repondreEnsemble(page, lettres) {
  const serveur = api(page);
  const articles = page.getByRole("article");
  await articles.nth(2).scrollIntoViewIfNeeded();
  await articles.nth(2).getByRole("textbox").waitFor();
  let cartes = 0;
  for (const article of await articles.all()) {
    const corps = article.locator("iframe").first();
    const zone = article.getByRole("textbox");
    await corps.waitFor();
    const message = await corps.boundingBox();
    const reponse = await zone.boundingBox();
    if (reponse.x >= message.x + message.width && Math.abs(reponse.y - message.y) < 60)
      cartes++;
  }
  const vides = (await serveur.lire("/drafts")).brouillons.length;
  await page.getByRole("link", { name: /même réponse/ }).click();
  const ecart = page.getByRole("listitem").filter({ hasText: "Le devis" });
  await ecart.getByRole("button", { name: /Écarter/ }).click();
  const message = "Rendez-vous mardi.";
  await page.getByRole("textbox", { name: "Votre réponse" }).fill(message);
  await page.locator('input[type="file"]').setInputFiles({
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Agenda"),
  });
  await page.getByRole("button", { name: "Envoyer à tous" }).click();
  const restants = await attendre(
    () => serveur.fils("repondre_plus_tard"),
    (liste) => liste.length <= 1,
  );
  let recus = 0;
  let separes = 0;
  for (const [objet, cible] of Object.entries(lettres)) {
    const reponses = banc("recus", cible.correspondant);
    recus += reponses.length;
    const [seule] = reponses;
    if (
      objet !== "Le devis" &&
      reponses.length === 1 &&
      seule.en_reponse_a === cible.message_id &&
      seule.destinataires.join() === cible.correspondant &&
      seule.pieces.join() === "notes.txt" &&
      seule.texte.startsWith(message)
    )
      separes++;
  }
  const ecartes = Number(restants.length === 1 && restants[0].objet === "Le devis");
  return { cartes, vides, recus, separes, ecartes };
}
