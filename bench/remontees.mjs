// Sonde d’acceptation de la carte « Faire remonter un fil sans réponse, comme HEY ». Une
// lettre envoyée par la flèche d’« Envoyer » attend dans « Va remonter ». Une lettre dont
// l’échéance arrive remonte en tête de la Réception, s’y ouvre et s’en retire. Une réponse
// reçue avant l’échéance annule la remontée. Pour ne pas attendre un jour, la sonde avance
// l’échéance des deux dernières lettres de quelques secondes.
import { execFileSync } from "node:child_process";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const script = fileURLToPath(new URL("./remontees.py", import.meta.url));
const python = (...args) =>
  execFileSync("python3", ["-B", script, ...args], { encoding: "utf8" }).trim();
const base = process.argv[2];
const adresse = python("--preparer");

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(15000);
  await connecter(page, base, adresse, adresse);
  const bouton = (nom) => page.getByRole("button", { name: nom, exact: true });
  const lire = async () =>
    (await page.request.get(new URL("/api/v1/bubble-ups", base).href)).json();
  /** Écrit une lettre à Zoé ; « Envoyer » part, d’abord par le geste donné. */
  async function ecrire(objet) {
    await page.goto(new URL("/ecrire", base).href);
    const a = page.getByLabel("À", { exact: true });
    await a.fill("zoe@exemple.test");
    await a.press("Enter");
    await bouton("Corriger zoe@exemple.test").waitFor();
    await page.getByRole("textbox", { name: "Objet" }).fill(objet);
    await page
      .getByRole("textbox", { name: "Contenu du message" })
      .fill("Avez-vous pu regarder ?");
  }
  /** Avance l’échéance de la prochaine demande d’envoi à quelques secondes. */
  async function avancer(secondes) {
    await page.route("**/api/v1/drafts/*/send", async (route) => {
      const corps = route.request().postDataJSON();
      corps.remonter_le = Math.floor(Date.now() / 1000) + secondes;
      await route.continue({ postData: JSON.stringify(corps) });
    });
  }
  /** Attend que la lettre de cet objet satisfasse `condition` dans la liste lue. */
  async function attendre(condition) {
    for (let essai = 0; essai < 60; essai++) {
      const lu = await lire();
      if (condition(lu)) return lu;
      await pause(500);
    }
    return lire();
  }
  const objets = (liste) => liste.map((r) => r.objet);

  // Par la flèche d’« Envoyer » : demain par défaut, la lettre attend dans « Va remonter ».
  await ecrire("Relance du devis");
  await bouton("Options d’envoi").click();
  await bouton("Maintenant, et faire remonter sans réponse…").click();
  await bouton("Envoyer et faire remonter").click();
  await page.getByRole("heading", { name: "Réception" }).waitFor();
  await page.goto(new URL("/remontees", base).href);
  await page.getByRole("heading", { name: "Va remonter", level: 1 }).waitFor();
  await page.getByText("Relance du devis").first().waitFor();
  const a_venir = await page.getByRole("button", { name: "Annuler la remontée" }).count();

  // L’échéance arrivée sans réponse, le fil remonte en tête de la Réception.
  await avancer(2);
  await ecrire("Point sur le chantier");
  await bouton("Envoyer").click();
  await page.getByRole("heading", { name: "Réception" }).waitFor();
  await page.unroute("**/api/v1/drafts/*/send");
  await attendre((lu) =>
    lu.remontees.some((r) => r.objet === "Point sur le chantier" && r.fil),
  );
  await page.goto(new URL("/reception", base).href);
  const section = page.getByRole("region", { name: "Remontés" });
  await section.getByText("Point sur le chantier").waitFor();
  const remontes = await section.getByRole("listitem").count();
  const ouvrables = await section.getByRole("link", { name: "Point sur le chantier" }).count();
  await section.getByRole("button", { name: "Retirer" }).click();
  await section.waitFor({ state: "detached" });
  const retraits = Number(!objets((await lire()).remontees).includes("Point sur le chantier"));

  // Une réponse reçue avant l’échéance annule la remontée.
  await avancer(6);
  await ecrire("Question rapide");
  await bouton("Envoyer").click();
  await page.getByRole("heading", { name: "Réception" }).waitFor();
  await page.unroute("**/api/v1/drafts/*/send");
  const avant = await attendre((lu) => objets(lu.a_venir).includes("Question rapide"));
  const question = avant.a_venir.find((r) => r.objet === "Question rapide");
  python("--repondre", adresse, question.id);
  await pause(6000);
  const apres = await attendre(
    (lu) => ![...lu.a_venir, ...lu.remontees].some((r) => r.objet === "Question rapide"),
  );
  const annulees = Number(
    ![...apres.a_venir, ...apres.remontees].some((r) => r.objet === "Question rapide"),
  );
  console.log(JSON.stringify({ a_venir, remontes, ouvrables, retraits, annulees }));
} finally {
  await navigateur.close();
}
