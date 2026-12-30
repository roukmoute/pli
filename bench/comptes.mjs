import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { avatarBoites, connecter, ouvrirNavigateur } from "./navigateur.mjs";
import { lettrePartie } from "./redaction-commune.mjs";

const base = process.argv[2];
const sonde = fileURLToPath(new URL("./comptes.py", import.meta.url));
const imap = (...args) =>
  JSON.parse(
    execFileSync("python3", ["-B", sonde, ...args], { encoding: "utf8" }),
  );
const [alice, bob] = imap();
const navigateur = await ouvrirNavigateur();
const contexte = await navigateur.newContext();
const page = await contexte.newPage();
page.setDefaultTimeout(15000);
const url = (chemin) => new URL("/api/v1" + chemin, base).href;
const bouton = (p, nom) => p.getByRole("button", { name: nom, exact: true });
const compte = async () =>
  (await (await page.request.get(url("/session"))).json()).account_id;
const options = (id) => ({ headers: { "X-Pli-Compte": String(id) } });
const get = async (chemin, id) => {
  const reponse = await page.request.get(url(chemin), options(id));
  assert.equal(reponse.status(), 200, chemin);
  return reponse.json();
};
const fil = (p, nom) => p.locator("main [data-fil]", { hasText: nom });
async function menu(p, adresse) {
  await avatarBoites(p, adresse).click();
  await p.getByRole("link", { name: "Comptes et réglages" }).click();
}
async function changer(de, vers) {
  await menu(page, de);
  await bouton(page, vers).click();
  await avatarBoites(page, vers).waitFor();
}
async function ajouterTexte(id, objet) {
  const reponse = await page.request.put(url("/drafts/" + randomUUID()), {
    ...options(id),
    data: {
      version_attendue: 0,
      objet,
      texte: objet,
      html: "<p>" + objet + "</p>",
      destinataires: { to: [], cc: [], bcc: [] },
    },
  });
  assert.equal(reponse.status(), 200);
}
async function evenement(id) {
  return page.evaluate(async (id) => {
    const controle = new AbortController();
    try {
      const res = await fetch("/api/v1/events?compte=" + id, {
        signal: controle.signal,
      });
      const reader = res.body.getReader();
      const decode = new TextDecoder();
      let flux = "";
      while (!flux.includes("\n\n")) {
        const { value, done } = await reader.read();
        if (done) throw Error("Flux clos");
        flux += decode.decode(value, { stream: true });
      }
      return JSON.parse(
        flux
          .split("\n")
          .find((l) => l.startsWith("data:"))
          .slice(5),
      ).compte;
    } finally {
      controle.abort();
    }
  }, id);
}
async function caches(id) {
  return page.evaluate(async (id) => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open("pli-courrier");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const req = db.transaction("lectures").objectStore("lectures").getAll();
        req.onsuccess = () =>
          resolve(
            req.result.filter(
              (l) =>
                l.espace.replace(/^operations\./, "").split(".")[1] ===
                String(id),
            ).length,
          );
        req.onerror = () => reject(req.error);
      });
    } finally {
      db.close();
    }
  }, id);
}
try {
  await connecter(page, base, alice, alice, true);
  const a = await compte();
  const ongletAlice = await contexte.newPage();
  await ongletAlice.goto(new URL("/reception/boite?boite=" + a, base).href);
  await fil(ongletAlice, "Courrier de Alice").waitFor();
  await ajouterTexte(a, "Brouillon Alice");
  await fil(page, "Courrier de Alice").click();
  await page.getByTitle("Contenu du message").first().waitFor();
  const lectureAlice = new URL(page.url()).pathname;
  const idAlice = (
    await get(
      "/threads/" +
        encodeURIComponent(decodeURIComponent(lectureAlice.split("/")[2])),
      a,
    )
  )[0].id;

  await page.setViewportSize({ width: 390, height: 844 });
  const avatarAlice = page.getByRole("banner").getByRole("link", { name: alice, exact: true });
  await avatarAlice.click();
  await bouton(page, "Ajouter une boîte").click();
  await bouton(page, "Ajouter une autre boîte").click();
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
  );
  await page.getByLabel("Adresse de messagerie").fill(bob);
  await page.getByLabel("Secret de messagerie").fill(bob);
  await bouton(page, "Vérifier la connexion").click();
  await page.getByRole("main").getByText(bob, { exact: true }).waitFor();
  const avant = (await get("/accounts", a)).boites.length;
  await bouton(page, "Rattacher la boîte").click();
  await bouton(page, "Continuer").click();
  await bouton(page, "Ouvrir la Réception unifiée").waitFor();
  const etiquettes = await page.locator("main small[data-couleur]").count();
  await bouton(page, "Ouvrir la Réception unifiée").click();
  await fil(page, "Courrier de Bob").waitFor();
  const b = await compte();
  assert.notEqual(a, b);
  await fil(page, "Courrier de Alice").waitFor();
  await changer("Toutes les boîtes", bob);
  await fil(page, "Courrier de Bob").waitFor();
  const aAvant = imap(alice),
    bAvant = imap(bob);
  assert.deepEqual(Object.keys(aAvant.INBOX), Object.keys(bAvant.INBOX));
  assert.equal(Object.keys(bAvant.INBOX).length, 1);
  assert.equal(await fil(page, "Courrier de Alice").count(), 0);
  await ongletAlice.reload();
  await fil(ongletAlice, "Courrier de Alice").waitFor();
  assert.equal(await fil(ongletAlice, "Courrier de Bob").count(), 0);
  const listes = await Promise.all([
    get("/views/reception", a),
    get("/views/reception", b),
  ]);
  assert.deepEqual(
    listes.map((p) => p.compte),
    [a, b],
  );
  const evenements = await Promise.all([evenement(a), evenement(b)]);
  assert.deepEqual(evenements, [a, b]);
  const refus = await page.request.get(
    url("/messages/" + idAlice + "/headers"),
    options(b),
  );
  assert.equal(refus.status(), 404);
  assert.equal((await get("/drafts", b)).brouillons.length, 0);
  await ajouterTexte(b, "Brouillon Bob");
  const brouillons = (
    await Promise.all([get("/drafts", a), get("/drafts", b)])
  ).map((l) => l.brouillons);
  assert.deepEqual(
    brouillons.map((l) => l.map((b) => b.objet)),
    [["Brouillon Alice"], ["Brouillon Bob"]],
  );
  await fil(page, "Courrier de Bob").click();
  await page.getByTitle("Contenu du message").first().waitFor();
  const lectureBob = new URL(page.url()).pathname;
  await changer(bob, alice);
  await page.getByTitle("Contenu du message").first().waitFor();
  const retourAlice = Number(new URL(page.url()).pathname === lectureAlice);
  assert.equal(retourAlice, 1);
  const gardeClient = await caches(a);
  assert.ok(gardeClient > 0);
  await changer(alice, bob);
  await page.getByTitle("Contenu du message").first().waitFor();
  const retourBob = Number(new URL(page.url()).pathname === lectureBob);
  assert.equal(retourBob, 1);
  assert.ok((await caches(b)) > 0);
  await page.goBack();
  await fil(page, "Courrier de Bob").waitFor();
  assert.equal(new URL(page.url()).searchParams.get("boite"), String(b));
  assert.equal(await fil(page, "Courrier de Alice").count(), 0);

  // Un nouvel onglet sans cache de courrier envoie depuis la boîte qu’il affiche.
  const autreSession = await navigateur.newContext();
  const envoi = await autreSession.newPage();
  await connecter(envoi, base, alice, alice, false);
  await menu(envoi, "Toutes les boîtes");
  await bouton(envoi, bob).click();
  await fil(envoi, "Courrier de Bob").waitFor();
  await envoi.getByRole("link", { name: "Écrire", exact: true }).click();
  const destinataire = "temoin-" + randomUUID() + "@recette.test";
  const aQui = envoi.getByLabel("À", { exact: true });
  await aQui.fill(destinataire);
  await aQui.press("Enter");
  await envoi
    .getByRole("textbox", { name: "Objet", exact: true })
    .fill("Depuis la seconde boîte");
  await envoi
    .getByRole("textbox", { name: "Contenu du message" })
    .fill("Courrier de recette.");
  await bouton(envoi, "Envoyer").click();
  // La boîte de Bob, ouverte sans `connecter`, garde ses dix secondes d’annulation.
  await lettrePartie(envoi).waitFor({ timeout: 30000 });
  let expediteurs = [];
  for (let i = 0; i < 30 && !expediteurs.length; i++) {
    expediteurs = imap("--expediteurs", destinataire);
    if (!expediteurs.length) await pause(150);
  }
  assert.deepEqual(expediteurs, [bob]);
  assert.deepEqual(await envoi.evaluate(() => indexedDB.databases()), []);
  await autreSession.close();

  await menu(page, bob);
  await bouton(page, "Retirer cette boîte").click();
  await page.getByText(/Le courrier reste chez votre hébergeur/).waitFor();
  await bouton(page, "Retirer de Pli").click();
  await avatarAlice.waitFor();
  const restantes = await (await page.request.get(url("/accounts"))).json();
  assert.deepEqual(
    restantes.boites.map((x) => x.id),
    [a],
  );
  assert.equal(
    (await page.request.get(url("/folders"), options(b))).status(),
    403,
  );
  assert.equal(await caches(b), 0);
  assert.ok((await caches(a)) > 0);
  assert.deepEqual(imap(bob), bAvant);
  console.log(
    JSON.stringify({
      avant,
      etiquettes,
      expediteurs: expediteurs.filter((adresse) => adresse === bob).length,
      listes: listes.length,
      evenements: new Set(evenements).size,
      brouillons: brouillons.flat().length,
      refus: refus.status(),
      retours: retourAlice + retourBob,
      restantes: restantes.boites.length,
      caches_retires: await caches(b),
      lettres_distantes: Object.keys(imap(bob).INBOX).length,
    }),
  );
} finally {
  await navigateur.close();
}
