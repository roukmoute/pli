import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
function banc(...args) {
  const script = fileURLToPath(new URL("./dossiers.py", import.meta.url));
  return execFileSync("python3", ["-B", script, ...args], {
    encoding: "utf8",
  }).trim();
}
const adresse = banc("--preparer");
// Lecture directe de la boîte, sans passer par le webmail.
const boite = () => JSON.parse(banc(adresse));

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({
    viewport: { width: 1280, height: 900 },
  });
  page.setDefaultTimeout(9000);
  await connecter(page, base, adresse, adresse);
  await page.getByText("Fil A", { exact: true }).waitFor();
  // Un rechargement de la page effacerait ce témoin.
  await page.evaluate(() => {
    window.temoin = true;
  });
  const menu = page.getByRole("dialog", { name: "Menu" });
  const gestion = page.getByRole("dialog", { name: "Gérer les dossiers" });
  const selecteur = page.getByRole("dialog", { name: "Déplacer 1 fil" });
  const commande = (nom) => page.getByRole("button", { name: nom, exact: true });
  const geree = (nom) => gestion.getByRole("button", { name: nom, exact: true });
  const coche = page.getByRole("checkbox", {
    name: "Sélectionner Fil A",
    exact: true,
  });
  async function gerer() {
    await commande("Menu").click();
    await menu.getByRole("button", { name: "Gérer les dossiers" }).click();
    await gestion.waitFor();
  }
  // Ferme la gestion, puis compte les entrées de ce nom dans le menu resté ouvert.
  async function dansLeMenu(nom) {
    await geree("Fermer").click();
    await gestion.waitFor({ state: "detached" });
    const liens = await menu.getByRole("link", { name: nom, exact: true }).count();
    await menu.getByRole("button", { name: "Fermer le menu" }).click();
    await menu.waitFor({ state: "detached" });
    return liens;
  }
  // Ouvre le sélecteur de destination d’un fil et y compte chacun de ces dossiers.
  async function dansLeSelecteur(...noms) {
    await coche.check();
    await commande("Plus").click();
    await commande("Déplacer").click();
    await selecteur.waitFor();
    const proposes = [];
    for (const nom of noms)
      proposes.push(
        await selecteur.getByRole("button", { name: nom, exact: true }).count(),
      );
    await selecteur.getByRole("button", { name: "Annuler", exact: true }).click();
    await selecteur.waitFor({ state: "detached" });
    await coche.uncheck();
    return proposes;
  }
  assert.deepEqual(boite().dossiers, ["Atelier", "INBOX", "Spam"]);

  // Créer un sous-dossier d’Atelier, puis lui donner un nom accentué.
  await gerer();
  await gestion.getByLabel("Nom du nouveau dossier").fill("Devis");
  await gestion.getByLabel("Ranger dans").selectOption({ label: "Atelier" });
  await geree("Créer le dossier").click();
  await geree("Renommer Atelier.Devis").click();
  await gestion.getByLabel("Nouveau nom de Atelier.Devis").fill("Été");
  await geree("Enregistrer").click();
  await geree("Renommer Atelier.Été").waitFor();
  if (process.env.PLI_CAPTURE_DOSSIERS)
    await page.screenshot({ path: process.env.PLI_CAPTURE_DOSSIERS });
  // La messagerie porte le nouveau nom, et plus l’ancien.
  assert.deepEqual(boite().dossiers, ["Atelier", "Atelier.Été", "INBOX", "Spam"]);
  assert.equal(await dansLeMenu("Atelier.Été"), 1);
  const [renommes, anciens] = await dansLeSelecteur(
    "Atelier.Été",
    "Atelier.Devis",
  );
  assert.equal(anciens, 0);

  // Masqué, le dossier quitte le menu et les choix de classement. Il reste dans la messagerie.
  await gerer();
  await geree("Masquer Atelier.Été").click();
  await geree("Réafficher Atelier.Été").waitFor();
  const masques =
    (await dansLeMenu("Atelier.Été")) + (await dansLeSelecteur("Atelier.Été"))[0];
  assert(boite().dossiers.includes("Atelier.Été"));

  await gerer();
  await geree("Réafficher Atelier.Été").click();
  await geree("Masquer Atelier.Été").waitFor();
  const reaffiches =
    (await dansLeMenu("Atelier.Été")) + (await dansLeSelecteur("Atelier.Été"))[0];
  assert.equal(await page.evaluate(() => window.temoin), true);
  console.log(JSON.stringify({ renommes, masques, reaffiches }));
} finally {
  await navigateur.close();
}
