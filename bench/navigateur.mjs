import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const requireWeb = createRequire(
  new URL("../web/package.json", import.meta.url),
);
const { chromium } = requireWeb("playwright-core");
export const tailles = [
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 1440, height: 900 },
];

export function avatarBoites(page, portee) {
  return page.getByRole("button", { name: `Boîtes · ${portee}`, exact: true });
}

export function executable() {
  const personnalise = process.env.PLI_CHROMIUM_BIN;
  if (personnalise) return personnalise;
  return [
    chromium.executablePath(),
    "/usr/bin/chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium-browser",
  ].find(existsSync);
}

export function preparer() {
  if (executable()) return;
  const cli = join(
    dirname(requireWeb.resolve("playwright-core/package.json")),
    "cli.js",
  );
  execFileSync(process.execPath, [cli, "install", "chromium"], {
    stdio: "inherit",
  });
}

/**
 * Suit le chargement d’une page : requêtes en cours, requêtes échouées, console et erreurs.
 * `rapport()` décrit l’état de la page quand un élément attendu ne paraît pas.
 */
export function observerChargement(page) {
  const enCours = new Map();
  const journal = [];
  const ecoutes = {
    request: (requete) => enCours.set(requete, performance.now()),
    requestfinished: (requete) => enCours.delete(requete),
    requestfailed: (requete) => {
      enCours.delete(requete);
      journal.push(`requête échouée ${requete.url()} : ${requete.failure()?.errorText}`);
    },
    response: (reponse) => {
      if (reponse.status() >= 400)
        journal.push(`réponse ${reponse.status()} à ${reponse.request().method()} ${reponse.url()}`);
    },
    console: (message) => journal.push(`console ${message.type()} : ${message.text()}`),
    pageerror: (erreur) => journal.push(`erreur : ${erreur.message}`),
  };
  for (const [evenement, ecoute] of Object.entries(ecoutes)) page.on(evenement, ecoute);
  return {
    arreter() {
      for (const [evenement, ecoute] of Object.entries(ecoutes)) page.off(evenement, ecoute);
    },
    async rapport() {
      const maintenant = performance.now();
      const texte = await page
        .evaluate(() => document.body?.innerText ?? "(pas de corps)")
        .catch((erreur) => `(illisible : ${erreur.message})`);
      const requetes = [...enCours].map(
        ([requete, debut]) =>
          `${requete.method()} ${requete.url()} depuis ${Math.round(maintenant - debut)} ms`,
      );
      return [
        `Texte de la page : ${JSON.stringify(texte)}`,
        `Requêtes en cours : ${requetes.join(" ; ") || "aucune"}`,
        ...journal,
      ].join("\n");
    },
  };
}

/** Attend `attente`, ou lève une erreur qui décrit l’état de la page. */
export async function decrire(chargement, attente) {
  try {
    await attente;
  } catch (erreur) {
    // Node affiche la pile de l’erreur, figée à sa création : le rapport en fait partie.
    throw new Error(`${erreur.message}\n${await chargement.rapport()}`, { cause: erreur });
  }
}

/** Les parcours de courrier passent la visite des seules boîtes neuves. */
export async function passerVisite(page) {
  const passer = page.getByRole("button", { name: /^(Passer la visite|Skip the tour)$/ });
  const reception = page.getByRole("heading", { name: /^(Réception|Inbox)$/ });
  await passer.or(reception).first().waitFor();
  if (await passer.isVisible()) await passer.click();
}

/**
 * Connecte la page à cette boîte. Sauf `delaiAnnulation: null`, la recette règle aussi le
 * délai d’annulation (aucun, par défaut) : ses lettres partent tout de suite, sans les dix
 * secondes qu’une boîte retient sans réglage.
 */
export async function connecter(
  page,
  base,
  adresse,
  secret,
  confiance = false,
  { delaiAnnulation = 0 } = {},
) {
  const chargement = observerChargement(page);
  try {
    await page.goto(new URL("/reception", base).href);
    await decrire(chargement, page.getByLabel("Adresse de messagerie").waitFor());
    await page.getByLabel("Adresse de messagerie").fill(adresse);
    await page.getByLabel("Secret de messagerie").fill(secret);
    if (confiance) await page.getByLabel("Appareil de confiance").check();
    await page.getByRole("button", { name: "Se connecter" }).click();
    await decrire(chargement, passerVisite(page));
    // Après la connexion aussi, une Réception absente décrit la page.
    await decrire(
      chargement,
      page.getByRole("heading", { name: "Réception", exact: true }).waitFor(),
    );
  } finally {
    chargement.arreter();
  }
  if (delaiAnnulation !== null) await reglerDelaiAnnulation(page, delaiAnnulation);
}

/**
 * Règle le délai d’annulation de la boîte connectée, sans toucher ses autres préférences.
 * Une session qui réunit plusieurs boîtes veut la boîte nommée : celle de la connexion.
 */
export async function reglerDelaiAnnulation(page, delai) {
  const api = (chemin) => new URL(`/api/v1${chemin}`, page.url()).href;
  const session = await (await page.request.get(api("/session"))).json();
  const headers = { "X-Pli-Compte": String(session.account_id) };
  const actuelles = await (await page.request.get(api("/compose-preferences"), { headers })).json();
  if (actuelles.delai_annulation === delai) return;
  const reponse = await page.request.put(api("/compose-preferences"), {
    headers,
    data: { ...actuelles, delai_annulation: delai },
  });
  if (!reponse.ok()) throw new Error(`Délai d’annulation non réglé : ${reponse.status()}`);
}

export async function attendreDepot(page, id, version = 1, texte) {
  const url = new URL(`/api/v1/drafts/${id}`, page.url()).href;
  const fin = Date.now() + 12000;
  do {
    const reponse = await page.request.get(url);
    if (reponse.ok()) {
      const brouillon = await reponse.json();
      if (brouillon.version >= version && brouillon.depot === "depose" &&
          (texte === undefined || brouillon.texte === texte)) return;
    }
    await new Promise((suite) => setTimeout(suite, 100));
  } while (Date.now() < fin);
  throw new Error("La version attendue du brouillon n’a pas été déposée.");
}

export function ouvrirNavigateur() {
  return chromium.launch({ executablePath: executable(), headless: true });
}
