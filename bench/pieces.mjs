import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
// Le serveur du scénario limite une pièce à 1 Mio. Un morceau fait 256 Kio.
const KIO = 1024;
const MORCEAU = 256 * KIO;
const MORCEAUX = "**/api/v1/drafts/*/attachments";

function banc(...args) {
  const script = fileURLToPath(new URL("./brouillons.py", import.meta.url));
  return execFileSync("python3", ["-B", script, ...args], {
    encoding: "utf8",
  }).trim();
}
const adresse = banc("--preparer");
const fichier = (nom, octets) => ({
  name: nom,
  mimeType: "application/pdf",
  buffer: Buffer.alloc(octets, 1),
});

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({
    viewport: { width: 1280, height: 900 },
  });
  page.setDefaultTimeout(9000);
  await connecter(page, base, adresse, adresse);
  const choix = page.getByLabel("Choisir les fichiers à joindre");
  const pieces = page.getByRole("list", { name: "Pièces jointes" });
  const ligne = (nom) => pieces.getByRole("listitem").filter({ hasText: nom });
  const commande = (nom) =>
    page.getByRole("button", { name: nom, exact: true });
  const objet = page.getByRole("textbox", { name: "Objet", exact: true });
  const corps = page.getByRole("textbox", { name: "Contenu du message" });
  let brouillon;
  // Pièces du brouillon telles que le serveur les connaît.
  async function jointes() {
    const reponse = await page.request.get(
      new URL(`/api/v1/drafts/${brouillon}`, base).href,
    );
    assert.equal(reponse.status(), 200);
    return (await reponse.json()).pieces;
  }
  // Tant que la porte est fermée, chaque morceau y attend : il passe, ou il est coupé.
  const portes = [];
  let retenir = true;
  const garder = async (route) => {
    const passe =
      !retenir || (await new Promise((decider) => portes.push(decider)));
    // Une requête que la page a déjà annulée n’a plus de suite à recevoir.
    await (passe ? route.continue() : route.abort()).catch(() => {});
  };
  await page.route(MORCEAUX, garder);
  async function porte() {
    for (let essai = 0; essai < 300 && !portes.length; essai++)
      await page.waitForTimeout(20);
    assert.equal(portes.length, 1, "Aucun morceau n’attend.");
    return portes.shift();
  }

  await page.getByRole("link", { name: "Écrire", exact: true }).click();
  await objet.fill("Plan d’été");
  await corps.click();
  await page.keyboard.type("Bonjour, voici le plan.");

  // Le transfert avance morceau par morceau, puis s’annule.
  await choix.setInputFiles(fichier("plan.pdf", 700 * KIO));
  await ligne("plan.pdf").getByText("0 %", { exact: true }).waitFor();
  (await porte())(true);
  await ligne("plan.pdf").getByText("36 %", { exact: true }).waitFor();
  const progression = Number(
    (await ligne("plan.pdf").getByRole("status").innerText()).replace(
      /\D/g,
      "",
    ),
  );
  await page.waitForURL(/\/ecrire\/[0-9a-f-]{36}$/);
  brouillon = new URL(page.url()).pathname.split("/").at(-1);
  const retenue = await porte();
  await commande("Annuler le transfert de plan.pdf").click();
  await ligne("plan.pdf").getByText("Transfert annulé").waitFor();
  // Le morceau annulé n’arrive pas au serveur.
  retenue(false);
  const [arretee] = await jointes();
  const annules = Number(
    arretee.recu === MORCEAU && arretee.etat === "en_cours",
  );

  // La reprise repart de ce que le serveur a reçu, sans renvoyer le début.
  retenir = false;
  const positions = [];
  page.on("request", (requete) => {
    if (requete.method() === "POST" && requete.url().endsWith("/attachments"))
      positions.push(Number(requete.headers()["x-pli-position"]));
  });
  await commande("Reprendre le transfert de plan.pdf").click();
  await ligne("plan.pdf").getByText("Jointe", { exact: true }).waitFor();
  const reprises = Number(
    JSON.stringify(positions) === JSON.stringify([MORCEAU, 2 * MORCEAU]) &&
      (await jointes())[0].etat === "complete",
  );

  // Une panne de transfert ne touche ni au texte ni à la pièce déjà jointe.
  await page.unrouteAll({ behavior: "wait" });
  let pannes = 1;
  await page.route(MORCEAUX, (route) => {
    if (pannes === 0) return route.continue();
    pannes--;
    return route.abort("connectionreset");
  });
  await choix.setInputFiles(fichier("notes.pdf", 300 * KIO));
  await ligne("notes.pdf").getByText("Le transfert a échoué").waitFor();
  const textes = Number(
    (await objet.inputValue()) === "Plan d’été" &&
      (await corps.innerText()).includes("Bonjour, voici le plan.") &&
      (await ligne("plan.pdf").getByText("Jointe", { exact: true }).count()) ===
        1,
  );
  // Le fichier en panne se reprend. Un autre se retire.
  await commande("Reprendre le transfert de notes.pdf").click();
  await ligne("notes.pdf").getByText("Jointe", { exact: true }).waitFor();
  const repris = (await jointes()).filter(
    (piece) => piece.nom === "notes.pdf" && piece.etat === "complete",
  ).length;
  pannes = 1;
  await choix.setInputFiles(fichier("essai.pdf", 10 * KIO));
  await ligne("essai.pdf").getByText("Le transfert a échoué").waitFor();
  const avant = await pieces.getByRole("listitem").count();
  await commande("Retirer essai.pdf").click();
  await ligne("essai.pdf").waitFor({ state: "detached" });
  const retires = avant - (await pieces.getByRole("listitem").count());

  // Un fichier trop gros est refusé avec la taille autorisée. Le brouillon reste.
  await choix.setInputFiles(fichier("gros.zip", 1536 * KIO));
  const refus = ligne("gros.zip").getByText(
    "Refusé : la taille autorisée est de 1 Mo",
  );
  await refus.waitFor();
  const refuses = await refus.count();
  const gardes = (await jointes()).filter(
    (piece) => piece.etat === "complete",
  ).length;
  assert.equal(await objet.inputValue(), "Plan d’été");

  // Un transfert interrompu, puis la page rechargée : la pièce est à joindre à nouveau.
  await page.unrouteAll({ behavior: "wait" });
  retenir = true;
  await page.route(MORCEAUX, garder);
  await choix.setInputFiles(fichier("carte.pdf", 600 * KIO));
  (await porte())(true);
  await ligne("carte.pdf").getByText("42 %", { exact: true }).waitFor();
  const suspendue = await porte();
  await commande("Annuler le transfert de carte.pdf").click();
  await ligne("carte.pdf").getByText("Transfert annulé").waitFor();
  suspendue(false);
  if (process.env.PLI_CAPTURE_PIECES) {
    // La capture attend que le suivi du brouillon ait rendu son issue.
    await page
      .getByText("Enregistré dans Brouillons", { exact: true })
      .waitFor();
    await page.screenshot({ path: process.env.PLI_CAPTURE_PIECES });
  }
  await page.unrouteAll({ behavior: "wait" });
  await page.reload();
  await ligne("carte.pdf").getByText("À joindre à nouveau").waitFor();
  const a_rejoindre = await pieces.getByText("À joindre à nouveau").count();
  // Le texte, lui, est revenu avec le brouillon, et les pièces jointes aussi.
  assert.equal(await objet.inputValue(), "Plan d’été");
  assert.match(await corps.innerText(), /Bonjour, voici le plan\./);
  assert.equal(await pieces.getByText("Jointe", { exact: true }).count(), 2);
  assert.equal(await ligne("gros.zip").count(), 0);
  console.log(
    JSON.stringify({
      progression,
      annules,
      reprises,
      textes,
      repris,
      retires,
      refuses,
      gardes,
      a_rejoindre,
    }),
  );
} finally {
  await navigateur.close();
}
