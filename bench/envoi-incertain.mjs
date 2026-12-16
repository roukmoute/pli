import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const chemin = (nom) => fileURLToPath(new URL(nom, import.meta.url));
const banc = (...args) =>
  execFileSync("python3", ["-B", chemin("./envoi.py"), ...args], {
    encoding: "utf8",
  }).trim();
const adresse = banc("--preparer");
// Le relais décide d’après le début de l’adresse de chaque destinataire.
const correspondant = (role) => `${role}-${adresse.slice("envoi-".length)}`;
const exemplaires = (boite, dossier, objet) =>
  JSON.parse(banc(boite, dossier, objet)).length;
// Jeton d’administration et identifiants fictifs du seul service de recette.
const JETON = "jeton-fictif-acceptation";
const TEMOIN = { username: "alice@recette.test", password: "alice-test" };

const relais = spawn("python3", ["-B", chemin("./relais_smtp.py")], {
  stdio: ["ignore", "pipe", "inherit"],
});
const [port] = await once(createInterface({ input: relais.stdout }), "line");

async function attendre(lire, accepte, delai = 30000) {
  const fin = Date.now() + delai;
  let valeur;
  do {
    valeur = await lire();
    if (accepte(valeur)) return valeur;
    await pause(150);
  } while (Date.now() < fin);
  throw new Error("Résultat attendu : " + JSON.stringify(valeur));
}

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({
    viewport: { width: 1280, height: 900 },
  });
  page.setDefaultTimeout(12000);
  const api = (route) => new URL("/api/v1" + route, base).href;
  const bouton = (nom) => page.getByRole("button", { name: nom, exact: true });
  const champ = (nom) => page.getByLabel(nom, { exact: true });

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

  await connecter(page, base, adresse, adresse, true);
  // Toute décision sur un envoi à vérifier serait une action de l’utilisateur.
  let decisions = 0;
  page.on("request", (r) => {
    if (r.method() === "POST" && /\/sends\/[^/]+\/(confirm|retry)$/.test(r.url()))
      decisions++;
  });
  const reponses = page
    .getByRole("list", { name: "Réponse du serveur à chaque destinataire" })
    .getByRole("listitem");
  const nommes = async (statut) =>
    (await reponses.allTextContents()).filter((l) => l.includes(statut))
      .length;
  async function ecrire(destinataires, objet) {
    await page.getByRole("link", { name: "Écrire", exact: true }).click();
    await page.getByRole("heading", { name: "Écrire", level: 1 }).waitFor();
    for (const destinataire of destinataires) {
      await champ("À").fill(destinataire);
      await champ("À").press("Enter");
      await bouton(`Corriger ${destinataire}`).waitFor();
    }
    await page.getByRole("textbox", { name: "Objet", exact: true }).fill(objet);
    await page
      .getByRole("textbox", { name: "Contenu du message" })
      .fill(`Contenu : ${objet}.`);
    const [poste] = await Promise.all([
      page.waitForResponse(
        (r) => r.request().method() === "POST" && r.url().endsWith("/send"),
      ),
      bouton("Envoyer").click(),
    ]);
    assert.equal(poste.status(), 202);
    return {
      recu: (await poste.json()).id,
      brouillon: new URL(poste.url()).pathname.split("/")[4],
      version: poste.request().postDataJSON().version_attendue,
    };
  }
  const etat = async (recu) =>
    (await (await page.request.get(api("/sends/" + recu))).json()).etat;

  // Trois destinataires, dont un refusé : l’écran nomme chacun.
  await ecrire(
    ["bob", "refuse", "dave"].map(correspondant),
    "Trois destinataires",
  );
  // La rédaction s’est refermée ; l’encart signale le refus et rouvre le détail.
  await bouton("Ouvrir").click();
  await page.getByText("Accepté par le serveur.", { exact: true }).waitFor();
  await reponses.nth(2).waitFor();
  const refuses = await nommes("refusé");
  const acceptes = await nommes("accepté");
  await bouton("Fermer").click();

  // La connexion tombe après la lettre : l’envoi est à vérifier, sans second envoi.
  const coupe = correspondant("coupure");
  const sujet = "Lettre coupée";
  const { recu } = await ecrire([coupe], sujet);
  await bouton("Ouvrir").click();
  await page
    .getByRole("alert")
    .filter({ hasText: "Envoi à vérifier." })
    .waitFor();
  await bouton("Confirmer l’envoi").waitFor();
  await bouton("Envoyer de nouveau").waitFor();
  const a_verifier = Number((await etat(recu)) === "incertain");
  // Au-delà du délai de reprise de la file, le relais n’a reçu qu’une soumission.
  await pause(11000);
  const livres = exemplaires(coupe, "INBOX", sujet);
  // Le fournisseur classe lui-même la lettre : sans aucun clic, elle est acceptée.
  banc("--classer", adresse, coupe, sujet);
  await page
    .getByText("Accepté par le serveur.", { exact: true })
    .waitFor({ timeout: 30000 });
  const confirmes = Number(
    (await attendre(
      () => etat(recu),
      (e) => e === "classe",
    )) === "classe" && decisions === 0,
  );
  const copies = exemplaires(adresse, "Gesendet", sujet);
  await bouton("Fermer").click();

  // Un refus définitif rend le brouillon tel quel.
  const objet = "Refus définitif";
  const refus = await ecrire([correspondant("refuse")], objet);
  // Refusée après que la rédaction s’est refermée, la lettre se rouvre depuis l’encart.
  await bouton("Ouvrir").click();
  await page
    .getByText("Le serveur d’envoi a refusé les destinataires.", {
      exact: false,
    })
    .waitFor();
  const brouillon = await (
    await page.request.get(api("/drafts/" + refus.brouillon))
  ).json();
  const champObjet = page.getByRole("textbox", { name: "Objet", exact: true });
  const intacts = Number(
    brouillon.objet === objet &&
      brouillon.texte === `Contenu : ${objet}.` &&
      brouillon.version === refus.version &&
      (await champObjet.inputValue()) === objet &&
      (await etat(refus.recu)) === "refuse",
  );

  // La liste des envois, ouverte depuis le menu, montre les trois envois.
  await bouton("Menu").click();
  await page
    .getByRole("dialog", { name: "Menu" })
    .getByRole("link", { name: "Envois", exact: true })
    .click();
  await page.getByRole("heading", { name: "Envois", level: 1 }).waitFor();
  const liste = page.getByRole("list", { name: "Envois", exact: true });
  await liste.getByText("Refusé", { exact: true }).waitFor();
  const envois = await liste.locator(":scope > li").count();

  console.log(
    JSON.stringify({
      refuses,
      acceptes,
      a_verifier,
      livres,
      confirmes,
      copies,
      intacts,
      envois,
    }),
  );
} finally {
  await navigateur.close();
  relais.kill();
}
