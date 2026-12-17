import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { attendreDepot, connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const COLLAGE = '"Zoé Müller" <zoe@exemple.test>, bob@exemple.test';
const LIEN = "https://exemple.test/plan";

function banc(...args) {
  const script = fileURLToPath(new URL("./brouillons.py", import.meta.url));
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
  await connecter(page, base, adresse, adresse);
  const champ = (nom) => page.getByLabel(nom, { exact: true });
  const etiquettes = (nom) =>
    page
      .getByRole("list", { name: `Destinataires ${nom}`, exact: true })
      .getByRole("listitem")
      .evaluateAll((lignes) =>
        lignes.map((ligne) => ligne.querySelector("button").title),
      );
  const objet = page.getByRole("textbox", { name: "Objet", exact: true });
  const corps = page.getByRole("textbox", { name: "Contenu du message" });

  await page.getByRole("link", { name: "Écrire", exact: true }).click();
  await page.getByRole("heading", { name: "Écrire", level: 1 }).waitFor();
  // Le focus initial va au destinataire.
  await page.waitForFunction(
    () => document.activeElement?.labels?.[0]?.textContent === "À",
  );

  // Coller deux adresses, dont une avec un nom accentué, crée deux destinataires.
  await champ("À").evaluate((saisie, texte) => {
    const presse = new DataTransfer();
    presse.setData("text", texte);
    saisie.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: presse,
        bubbles: true,
        cancelable: true,
      }),
    );
  }, COLLAGE);
  await page
    .getByRole("button", { name: "Corriger bob@exemple.test" })
    .waitFor();
  const colles = (await etiquettes("À")).length;

  // Une adresse incomplète est signalée, puis corrigée sur place. Comme chez HEY, Cc
  // et Cci attendent « Cc/Cci ».
  await page.getByRole("button", { name: "Cc/Cci", exact: true }).click();
  await champ("Cc").fill("carla@");
  await champ("Cc").press("Enter");
  const signalements = page.getByText("à corriger", { exact: true });
  await signalements.waitFor();
  const signalees = await signalements.count();
  await page.getByRole("button", { name: "Corriger carla@" }).click();
  const correction = page.getByRole("textbox", { name: "Corriger carla@" });
  await correction.fill("carla@exemple.test");
  await correction.press("Enter");
  await page
    .getByRole("button", { name: "Corriger carla@exemple.test" })
    .waitFor();
  const corrigees = signalees - (await signalements.count());
  await champ("Cci").fill("discret@exemple.test");
  await champ("Cci").press("Enter");
  await page
    .getByRole("button", { name: "Corriger discret@exemple.test" })
    .waitFor();
  // Un destinataire déjà présent est signalé, pas ajouté.
  await champ("Cc").fill("ZOE@exemple.test");
  await champ("Cc").press("Enter");
  await page
    .getByText("Déjà parmi les destinataires : ZOE@exemple.test")
    .waitFor();
  assert.deepEqual(await etiquettes("Cc"), ["carla@exemple.test"]);

  await objet.fill("Plan d’été");
  // Le corps : un paragraphe, une liste, un lien et une citation.
  page.on("dialog", (demande) => demande.accept(LIEN));
  const outil = (nom) =>
    page
      .getByRole("toolbar", { name: "Mise en forme" })
      .getByRole("button", { name: nom, exact: true });
  await corps.click();
  await page.keyboard.type("Bonjour Zoé,");
  await page.keyboard.press("Enter");
  // Comme chez HEY, la mise en forme paraît après « A ».
  await page.getByRole("button", { name: "Mise en forme", exact: true }).click();
  await outil("Liste à puces").click();
  await page.keyboard.type("pommes");
  await page.keyboard.press("Enter");
  await page.keyboard.type("poires");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.type("le plan");
  await page.keyboard.press("Shift+Home");
  await outil("Lien").click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await outil("Citation").click();
  await page.keyboard.type("comme convenu");

  // La rédaction et ses trois enregistrements laissent les commandes stables.
  const sauvegarder = page.getByRole("button", { name: "Enregistrer", exact: true });
  await sauvegarder.evaluate((bouton) => {
    window.annoncesDeSauvegarde = 0;
    const commandes = bouton.parentElement;
    new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        if (mutation.target.parentElement?.closest("[role=status],[role=alert]") ||
            [...mutation.addedNodes].some((n) => n.nodeType === 1 && n.matches("[role=status],[role=alert]")))
          window.annoncesDeSauvegarde++;
      }
    }).observe(commandes, { childList: true, subtree: true, characterData: true });
  });
  await page.keyboard.press("Control+s");
  await page.waitForURL(/\/ecrire\/[^/]+$/);
  const id = new URL(page.url()).pathname.split("/").at(-1);
  await attendreDepot(page, id, 1);
  await objet.fill("Plan d’automne");
  await page.keyboard.press("Control+s");
  await attendreDepot(page, id, 2);
  await objet.fill("Plan d’hiver");
  await sauvegarder.click();
  await attendreDepot(page, id, 3);
  const annonces = await page.evaluate(() => window.annoncesDeSauvegarde);
  if (process.env.PLI_CAPTURE_REDACTION)
    await page.screenshot({ path: process.env.PLI_CAPTURE_REDACTION });
  const ecrit = {
    a: await etiquettes("À"),
    cc: await etiquettes("Cc"),
    cci: await etiquettes("Cci"),
    objet: await objet.inputValue(),
    html: await corps.innerHTML(),
  };

  // Dans la messagerie, le brouillon existe une seule fois, à sa dernière version.
  const lettres = deposees();
  const copies = lettres.length;
  const [lettre] = lettres;
  assert.equal(lettre.objet, "Plan d’hiver");
  assert.equal(lettre.brouillon, true);
  assert.deepEqual(lettre.a, [
    { nom: "Zoé Müller", adresse: "zoe@exemple.test" },
    { nom: "", adresse: "bob@exemple.test" },
  ]);
  assert.deepEqual(lettre.cc, [{ nom: "", adresse: "carla@exemple.test" }]);
  assert.deepEqual(lettre.cci, [{ nom: "", adresse: "discret@exemple.test" }]);
  for (const balise of ["<li>pommes</li>", `href="${LIEN}"`, "<blockquote>"])
    assert.ok(lettre.html.includes(balise), `${balise} absent de la lettre`);
  assert.match(lettre.texte, /pommes\s+poires/);

  // Fermer ne demande rien : tout est enregistré. On revient à la Réception.
  await page.getByRole("button", { name: "Fermer", exact: true }).click();
  await page.getByRole("heading", { name: "Réception", level: 1 }).waitFor();

  // Le menu mène aux brouillons. Un double-clic reprend une seule rédaction.
  const lectures = [];
  page.on("request", (requete) => {
    if (requete.url().endsWith(`/api/v1/drafts/${id}`)) lectures.push(requete);
  });
  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("link", { name: "Brouillons", exact: true })
    .click();
  await page.getByRole("heading", { name: "Brouillons", level: 1 }).waitFor();
  const ligne = page
    .getByRole("list", { name: "Brouillons", exact: true })
    .getByRole("link");
  await ligne.waitFor();
  assert.match(await ligne.innerText(), /Zoé Müller, bob@exemple\.test/);
  if (process.env.PLI_CAPTURE_BROUILLONS)
    await page.screenshot({ path: process.env.PLI_CAPTURE_BROUILLONS });
  await ligne.dblclick();
  await corps.waitFor();
  const repris = {
    a: await etiquettes("À"),
    cc: await etiquettes("Cc"),
    cci: await etiquettes("Cci"),
    objet: await objet.inputValue(),
    html: await corps.innerHTML(),
  };
  // Le serveur a assaini le contenu : listes, lien et citation y sont toujours.
  for (const balise of ["<li>pommes</li>", `href="${LIEN}"`, "<blockquote>"])
    assert.ok(repris.html.includes(balise), `${balise} absent à la reprise`);
  const intacts = Number(
    JSON.stringify({ ...repris, html: "" }) ===
      JSON.stringify({ ...ecrit, html: "" }),
  );
  const sessions = lectures.length;

  // Une version attendue périmée est refusée et n’écrase rien.
  const api = new URL(`/api/v1/drafts/${id}`, base).href;
  const avant = await (await page.request.get(api)).json();
  const perimee = await page.request.put(api, {
    data: {
      version_attendue: avant.version - 1,
      destinataires: { to: [], cc: [], bcc: [] },
      objet: "Écrasé",
      texte: "",
      html: "",
    },
  });
  assert.equal(perimee.status(), 409);
  const apres = await (await page.request.get(api)).json();
  const ecrasees = Number(JSON.stringify(apres) !== JSON.stringify(avant));
  assert.equal(deposees().length, 1);
  console.log(
    JSON.stringify({
      colles,
      corrigees,
      annonces,
      copies,
      intacts,
      sessions,
      ecrasees,
    }),
  );
} finally {
  await navigateur.close();
}
