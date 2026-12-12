// Répondre à la suite à trois fils par un relais qui accepte la première réponse, refuse
// la deuxième et coupe la connexion après la troisième. Seul le fil dont la réponse est
// acceptée quitte la pile. La sonde rend ses observations en JSON.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";
import {
  api,
  attendre,
  banc,
  empiler,
  ouvrirSerie,
  serie,
  suivreEnvois,
} from "./suite.mjs";

const base = process.argv[2];
const { adresse, lettres } = banc("preparer", "accord", "refuse", "coupure");
// Jeton d’administration et identifiants fictifs du seul service de recette.
const JETON = "jeton-fictif-acceptation";
const TEMOIN = { username: "alice@recette.test", password: "alice-test" };
const relais = spawn(
  "python3",
  ["-B", fileURLToPath(new URL("./relais_smtp.py", import.meta.url))],
  { stdio: ["ignore", "pipe", "inherit"] },
);
const [port] = await once(createInterface({ input: relais.stdout }), "line");

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({
    viewport: { width: 1280, height: 900 },
  });
  page.setDefaultTimeout(12000);
  // La soumission du profil en service passe désormais par le relais piégé.
  const serveurs = new URL("/api/admin/v1/servers", base).href;
  const autorisation = { Authorization: `Bearer ${JETON}` };
  const catalogue = await (
    await page.request.get(serveurs, { headers: autorisation })
  ).json();
  const { id, ...profil } = catalogue.servers.find((s) => s.active);
  const bascule = await page.request.put(`${serveurs}/${id}`, {
    headers: autorisation,
    data: {
      profile: { ...profil, smtp: { ...profil.smtp, port: Number(port) } },
      credentials: TEMOIN,
    },
  });
  assert.equal(bascule.status(), 200, await bascule.text());

  await connecter(page, base, adresse, adresse);
  const serveur = api(page);
  const pile = await empiler(page);
  const envois = suivreEnvois(page);
  await ouvrirSerie(page);
  const mode = serie(page);

  // Chaque réponse partie, la série passe au fil suivant.
  let passages = 0;
  const ordre = [];
  for (const [rang, suivante] of [
    [1, /^2 sur 3$/],
    [2, /^3 sur 3$/],
    [3, /^Vous avez parcouru toute la pile\.$/],
  ]) {
    await mode.position
      .filter({ hasText: new RegExp(`^${rang} sur 3$`) })
      .waitFor();
    const objet = await mode.objet();
    ordre.push(objet);
    const corps = mode.reponse.getByRole("textbox", {
      name: "Contenu du message",
    });
    await corps.click();
    await page.keyboard.type(`Réponse : ${objet}.`);
    await mode.commande("Envoyer et passer au suivant").click();
    await mode.position.filter({ hasText: suivante }).waitFor();
    passages++;
  }

  // L’issue de chaque envoi, d’après le correspondant du fil auquel il répond.
  assert.equal(envois.length, 3);
  const issue = { accord: "classe", refuse: "refuse", coupure: "incertain" };
  const idDe = (objet) => pile.find((f) => f.objet === objet).id;
  const roleDe = (objet) => lettres[objet].correspondant.split("-")[0];
  for (const [rang, envoi] of envois.entries())
    await attendre(
      () => serveur.etat(envoi),
      (etat) => etat === issue[roleDe(ordre[rang])],
    );
  const restants = (
    await attendre(
      () => serveur.fils("repondre_plus_tard"),
      (liste) => liste.length < 3,
    )
  ).map((f) => f.id);
  const dans = (role) =>
    ordre.filter((o) => roleDe(o) === role && restants.includes(idDe(o)))
      .length;
  const sortis = 3 - restants.length;
  const refuses = dans("refuse");
  const incertains = dans("coupure");
  assert.equal(dans("accord"), 0);

  // La page de la pile montre les deux fils restés, sous leur objet.
  await page.getByRole("link", { name: "Revenir à la pile" }).click();
  await page
    .getByRole("heading", { name: "Répondre plus tard", level: 1 })
    .waitFor();
  const attendus = ordre.filter((o) => roleDe(o) !== "accord");
  for (const objet of attendus)
    await page
      .locator("main [data-fil] [id^='objet-']")
      .filter({ hasText: objet })
      .waitFor();
  const retrouves = (
    await page.locator("main [data-fil] [id^='objet-']").allTextContents()
  ).filter((o) => attendus.includes(o)).length;

  console.log(
    JSON.stringify({ passages, sortis, refuses, incertains, retrouves }),
  );
} finally {
  await navigateur.close();
  relais.kill();
}
