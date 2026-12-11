// Sonde d’acceptation de la carte « Gérer les règles de tri par l’API Infomaniak » : la
// facture qu’une règle de l’hébergeur a déposée dans « Factures » y reste et n’attend pas
// au Screener, quand la lettre d’un autre expéditeur jamais vu, arrivée en Réception, y attend.
import { execFileSync } from "node:child_process";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const banc = (...args) =>
  execFileSync("python3", ["-B", fileURLToPath(new URL("./regles.py", import.meta.url)), ...args], {
    encoding: "utf8",
  }).trim();
const boite = banc("boite");

async function attendre(lire, delai = 30000) {
  const fin = Date.now() + delai;
  while (Date.now() < fin) {
    if (await lire()) return;
    await pause(250);
  }
  throw new Error("Condition jamais atteinte.");
}

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(15000);
  await connecter(page, base, boite, boite, true);
  await page.locator("[data-fil]", { hasText: "Bienvenue" }).waitFor();
  // Le premier import fixe le repère du tri ; la règle classe ensuite, navigateur ouvert ou non.
  banc("classer", boite);
  let expediteurs = [];
  await attendre(async () => {
    const tri = await (await page.request.get(new URL("/api/v1/screener", base).href)).json();
    expediteurs = (tri.senders ?? []).map((s) => s.address);
    return expediteurs.some((adresse) => adresse.startsWith("inconnu-"));
  });

  // Le menu ouvre « Factures » : la facture classée y figure.
  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await page.getByRole("dialog", { name: "Menu" }).getByRole("link", { name: "Factures", exact: true }).click();
  await page.getByRole("heading", { name: "Factures", level: 1 }).waitFor();
  const facture = page.locator("[data-fil]", { hasText: "Facture de décembre" });
  await attendre(async () => {
    if ((await facture.count()) === 1) return true;
    await page.reload();
    await page.getByRole("heading", { name: "Factures", level: 1 }).waitFor();
    return false;
  });
  const classe = await facture.count();
  // Le tri relu après la visite du dossier : seule la lettre arrivée en Réception y attend.
  const tri = await (await page.request.get(new URL("/api/v1/screener", base).href)).json();
  const attente = (tri.senders ?? []).length;
  const classeAttente = (tri.senders ?? []).filter((s) => s.address.startsWith("facturation-")).length;

  console.log(JSON.stringify({ classe, attente, classe_attente: classeAttente }));
} finally {
  await navigateur.close();
}
