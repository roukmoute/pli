import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { attendreDepot, connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const ORIGINE = "<jardin-2@recette.test>";
const FIL = ["<jardin-0@recette.test>", "<jardin-1@recette.test>", ORIGINE];

function banc(...args) {
  const script = fileURLToPath(new URL("./reponses.py", import.meta.url));
  return execFileSync("python3", ["-B", script, ...args], {
    encoding: "utf8",
  }).trim();
}
const adresse = banc("--preparer");
// Lecture directe du dossier Brouillons, sans passer par le webmail.
const deposees = () => JSON.parse(banc(adresse));

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({
    viewport: { width: 1280, height: 900 },
  });
  page.setDefaultTimeout(9000);
  await connecter(page, base, adresse, adresse, true);
  const commande = (nom) =>
    page.getByRole("button", { name: nom, exact: true });
  const rapide = page.getByRole("region", { name: "Réponse rapide" });
  const corps = page.getByRole("textbox", { name: "Contenu du message" });
  // Sous la lettre, Répondre à tous et Transférer sont dans le menu Plus.
  async function deplier(nom) {
    if (nom === "Répondre" || (await commande(nom).count())) return;
    await commande("Plus").click();
  }
  // Brouillon que le serveur prépare quand on clique une commande de réponse.
  async function preparer(nom, action) {
    await deplier(nom);
    const [reponse] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith(`/${action}`)),
      commande(nom).click(),
    ]);
    assert.equal(reponse.status(), 200);
    return reponse.json();
  }
  async function fermerIntact(bouton, id) {
    const [reponse] = await Promise.all([
      page.waitForResponse((r) =>
        r.request().method() === "DELETE" && r.url().endsWith(`/drafts/${id}`)
      ),
      bouton.click(),
    ]);
    assert.ok(reponse.ok(), "Suppression du brouillon préparé");
  }
  const adresses = (liste) => liste.map((contact) => contact.address);

  await page.locator("main [data-fil]", { hasText: "Le jardin" }).click();
  // Répondre porte « Brouillon » quand une réponse attend en brouillon.
  await page.getByRole("button", { name: /^Répondre( Brouillon)?$/ }).waitFor();
  const fil = new URL(page.url()).pathname;

  // Répondre s’adresse à l’adresse de réponse de la lettre, sous cette lettre.
  const reponse = await preparer("Répondre", "reply");
  await rapide.getByText("Réponse à Atelier", { exact: true }).waitFor();
  const cibles = Number(
    JSON.stringify(adresses(reponse.destinataires.to)) ===
      JSON.stringify(["reponses@recette.test"]) &&
      reponse.destinataires.cc.length === 0,
  );
  await corps.click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("Entendu, à samedi.");
  await page.keyboard.press("Control+s");
  await attendreDepot(page, reponse.id, 2);
  if (process.env.PLI_CAPTURE_REPONSE)
    await page.screenshot({ path: process.env.PLI_CAPTURE_REPONSE });

  // Dans la messagerie, le brouillon porte les liens de la conversation.
  const [lettre] = deposees();
  assert.equal(lettre.objet, "Re: Le jardin");
  assert.deepEqual(adresses_imap(lettre.a), ["reponses@recette.test"]);
  const liens = Number(
    lettre.en_reponse_a === ORIGINE &&
      JSON.stringify(lettre.references) === JSON.stringify(FIL),
  );
  // La citation ne réintroduit ni script, ni image distante, ni lien actif.
  assert.ok(lettre.html.includes("<blockquote>"), "citation absente");
  assert.ok(lettre.html.includes("Entendu, à samedi."), "réponse absente");
  const html = `${lettre.html}${await corps.innerHTML()}`;
  const pieges = [
    "<script",
    "<img",
    "javascript:",
    "images.recette.test",
  ].filter((piege) => html.includes(piege)).length;

  // La rédaction complète poursuit le même brouillon. La fermer rouvre le fil.
  await rapide.getByRole("button", { name: "Agrandir" }).click();
  await page.getByRole("heading", { name: "Écrire", level: 1 }).waitFor();
  assert.equal(new URL(page.url()).pathname, `/ecrire/${reponse.id}`);
  await page
    .getByRole("button", { name: "Corriger reponses@recette.test" })
    .waitFor();
  await page.getByRole("button", { name: "Fermer", exact: true }).click();
  const reprendre = commande("Répondre Brouillon");
  await reprendre.waitFor();
  // Le fil se rouvre sur la lettre à laquelle on répond.
  const origine = `${fil}/message/${encodeURIComponent(reponse.origine.message)}`;
  const retours = Number(new URL(page.url()).pathname === origine);
  assert.equal(deposees().length, 1);

  // Le badge survit à une nouvelle visite. Un rechargement en pleine réponse
  // retrouve aussi la dernière saisie locale avant qu’elle atteigne le serveur.
  await page.reload();
  await reprendre.waitFor();
  const badges = await reprendre.count();
  // Après le rechargement, la grande lettre peut repousser le bouton sous
  // l’écran. Laisser le navigateur afficher la barre avant de viser le badge.
  await reprendre.scrollIntoViewIfNeeded();
  await page.evaluate(
    () => new Promise((suite) =>
      requestAnimationFrame(() => requestAnimationFrame(suite)),
    ),
  );
  await reprendre.click();
  await corps.waitFor();
  assert.ok((await corps.innerText()).includes("Entendu, à samedi."));
  const api = "**/api/v1/drafts/*";
  await page.route(api, (r) => r.request().method() === "PUT" ? r.abort() : r.continue());
  const derniere = "À dimanche, finalement.";
  await corps.fill(derniere);
  await page.reload();
  await corps.waitFor();
  const textes = Number((await corps.innerText()) === derniere);
  assert.equal(textes, 1);
  await page.unroute(api);
  await page.keyboard.press("Control+s");
  await attendreDepot(page, reponse.id, 3);
  await commande("Fermer").click();
  await reprendre.waitFor();

  // Répondre à tous reprend À et Cc sans l’adresse du compte ni doublon.
  const tous = await preparer("Répondre à tous", "reply-all");
  await rapide.waitFor();
  const destinataires = [
    ...adresses(tous.destinataires.to),
    ...adresses(tous.destinataires.cc),
  ].map((a) => a.toLowerCase());
  assert.deepEqual(adresses(tous.destinataires.to), [
    "reponses@recette.test",
    "zoe@exemple.test",
  ]);
  assert.deepEqual(adresses(tous.destinataires.cc), ["bob@exemple.test"]);
  assert.deepEqual(tous.destinataires.bcc, []);
  const propres = destinataires.filter((a) => a === adresse).length;
  const doublons = destinataires.length - new Set(destinataires).size;
  // Fermée sans avoir été écrite, cette réponse ne laisse pas de brouillon.
  await fermerIntact(rapide.getByRole("button", { name: "Fermer", exact: true }), tous.id);
  // Répondre porte « Brouillon » quand une réponse attend en brouillon.
  await page.getByRole("button", { name: /^Répondre( Brouillon)?$/ }).waitFor();

  // Transférer reprend le contenu assaini et la pièce jointe, par référence.
  const transfert = await preparer("Transférer", "forward");
  await page.getByRole("heading", { name: "Écrire", level: 1 }).waitFor();
  const reprises = await page
    .getByRole("list", { name: "Pièces reprises du message transféré" })
    .getByRole("listitem")
    .filter({ hasText: "plan.pdf" })
    .count();
  assert.equal(transfert.objet, "Fwd: Le jardin");
  assert.deepEqual(transfert.destinataires, { to: [], cc: [], bcc: [] });
  if (process.env.PLI_CAPTURE_TRANSFERT)
    await page.screenshot({ path: process.env.PLI_CAPTURE_TRANSFERT });
  await fermerIntact(page.getByRole("button", { name: "Fermer", exact: true }), transfert.id);
  // Répondre porte « Brouillon » quand une réponse attend en brouillon.
  await page.getByRole("button", { name: /^Répondre( Brouillon)?$/ }).waitFor();
  // Seule la réponse enregistrée reste, chez Pli comme dans la messagerie.
  const restants = await page.request.get(new URL("/api/v1/drafts", base).href);
  assert.equal((await restants.json()).brouillons.length, 1);
  console.log(
    JSON.stringify({
      cibles,
      liens,
      pieges,
      retours, badges, textes,
      propres,
      doublons,
      reprises,
    }),
  );
} finally {
  await navigateur.close();
}

function adresses_imap(contacts) {
  return contacts.map((contact) => contact.adresse);
}
