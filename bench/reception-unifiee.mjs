import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const sonde = fileURLToPath(new URL("./reception-unifiee.py", import.meta.url));
const imap = (...args) =>
  JSON.parse(
    execFileSync("python3", ["-B", sonde, ...args], { encoding: "utf8" }),
  );
async function attendre(lire, convient) {
  const fin = Date.now() + 25000;
  let dernier;
  do {
    dernier = await lire();
    if (convient(dernier)) return dernier;
    await pause(200);
  } while (Date.now() < fin);
  throw Error(
    "État attendu sur le banc de réception. Dernière valeur " +
      JSON.stringify(dernier),
  );
}
const [alice, bob, temoin] = imap("preparer");
const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({
    viewport: { width: 390, height: 844 },
  });
  page.setDefaultTimeout(12000);
  const api = (chemin) => new URL("/api/v1" + chemin, base).href;
  const bouton = (nom) => page.getByRole("button", { name: nom, exact: true });
  const ligne = (objet) => page.locator("main [data-fil]", { hasText: objet });
  await connecter(page, base, alice, alice);
  await ligne("Dossier bleu").waitFor();
  const a = (await (await page.request.get(api("/session"))).json()).account_id;
  const rattachement = await page.request.post(api("/accounts"), {
    data: { address: bob, password: bob },
  });
  assert.equal(rattachement.status(), 200);
  const b = (await rattachement.json()).account_id;
  const commun = new URL("/reception?boite=" + a, base).href;
  await page.goto(commun);
  // Le menu des boîtes se nomme par le texte qu’il montre.
  await page.locator('header a[href="/compte"]').filter({ hasText: "Toutes les boîtes" }).waitFor();
  for (const [objet, adresse] of [
    ["Dossier bleu", alice],
    ["Dossier vert", bob],
  ])
    await ligne(objet).getByTitle(adresse, { exact: true }).waitFor();
  const reperes = await page.locator("main [data-fil] small").count();
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
  );
  const badge = (p, objet, adresse) =>
    p.locator("main [data-fil]", { hasText: objet }).getByTitle(adresse, { exact: true });
  const aliceAvant = await badge(page, "Dossier bleu", alice).innerText();
  // La liste des boîtes réunies et leurs étiquettes s’ouvrent à la demande.
  await page.locator("main summary", { hasText: "boîtes réunies" }).click();
  const ouvrirEtiquettes = bouton("Étiquettes des boîtes");
  await ouvrirEtiquettes.click();
  await page.getByRole("combobox", { name: "Boîte aux lettres", exact: true }).selectOption(String(b));
  await page.getByRole("textbox", { name: "Nom de l’étiquette" }).fill("Atelier");
  await page.getByRole("radio", { name: "Turquoise" }).check();
  await bouton("Enregistrer").click();
  await ligne("Dossier vert").getByText("Atelier", { exact: true }).waitFor();
  await page.reload();
  await ligne("Dossier vert").getByText("Atelier", { exact: true }).waitFor();
  assert.equal(await badge(page, "Dossier bleu", alice).innerText(), aliceAvant);
  assert.equal(await badge(page, "Dossier vert", bob).getAttribute("data-couleur"), "5");
  const autre = await navigateur.newPage({ viewport: { width: 320, height: 720 } });
  await connecter(autre, base, alice, alice);
  const etiquetteBob = badge(autre, "Dossier vert", bob);
  await etiquetteBob.getByText("Atelier", { exact: true }).waitFor();
  assert.equal(await etiquetteBob.getAttribute("data-couleur"), "5");
  assert.equal(await badge(autre, "Dossier bleu", alice).innerText(), aliceAvant);
  assert.ok(await autre.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const etiquettes = await etiquetteBob.count();
  await autre.close();
  // Depuis l’onglet d’Alice, la réponse à Bob doit partir de Bob.
  await ligne("Dossier vert").click();
  await bouton("Répondre").click();
  await page
    .getByRole("textbox", { name: "Contenu du message" })
    .fill("Réponse de la boîte verte.");
  await bouton("Envoyer").click();
  const envoyeurs = await attendre(
    () => imap("expediteurs", temoin).filter((x) => x !== temoin),
    (x) => x.length > 0,
  );
  assert.deepEqual(envoyeurs, [bob]);
  await page.getByRole("button", {name: "Retour"}).click();
  await ligne("Dossier vert").waitFor();
  const checkbox = (objet) =>
    page.getByRole("checkbox", { name: "Sélectionner " + objet, exact: true });
  await checkbox("Dossier bleu").check();
  await checkbox("Dossier vert").check();
  const requetes = [];
  page.on("request", (r) => {
    if (
      r.method() === "POST" &&
      r.url() === api("/operations") &&
      r.postDataJSON().type === "archiver"
    )
      requetes.push([
        Number(r.headers()["x-pli-compte"]),
        r.postDataJSON().cibles.length,
      ]);
  });
  await bouton("Archiver la sélection").click();
  const lots = await attendre(
    () => [...requetes].sort((x, y) => x[0] - y[0]),
    (observes) => observes.length >= 2,
  );
  assert.deepEqual(lots, [[a, 1], [b, 1]]);
  const archives = [];
  for (const [adresse, objet] of [
    [alice, "Dossier bleu"],
    [bob, "Dossier vert"],
  ]) {
    const dossiers = await attendre(
      () => imap("dossiers", adresse),
      (d) => d.archives.includes(objet) && !d.reception.includes(objet),
    );
    assert.deepEqual(dossiers.archives, [objet]);
    archives.push(adresse);
  }
  // La même nouvelle adresse écrit aux deux comptes. Seule Alice l’accepte.
  const tiers = "tiers-" + randomUUID() + "@recette.test";
  imap("arrivees", alice, bob, tiers);
  const options = (id) => ({ headers: { "X-Pli-Compte": String(id) } });
  const entree = async (id) =>
    (
      await (
        await page.request.get(api("/screener?details=true"), options(id))
      ).json()
    ).expediteurs.find((x) => x.adresse === tiers);
  const invitation = await attendre(() => entree(a), Boolean);
  await attendre(() => entree(b), Boolean);
  const decision = await page.request.post(api("/screener/decisions"), {
    ...options(a),
    data: {
      adresse: tiers,
      decision: "accepte",
      destination: "reception",
      revision_attendue: invitation.revision,
    },
  });
  assert.equal(decision.status(), 200);
  await ligne("Invitation du nord").getByTitle(alice, { exact: true }).waitFor();
  assert.equal(await ligne("Invitation du sud").count(), 0);
  const enAttente = await entree(b);
  assert.equal(enAttente.etat, "en_attente");
  console.log(
    JSON.stringify({
      reperes,
      etiquettes,
      signatures: envoyeurs.length,
      archives: archives.length,
      lots: requetes.length,
      attente: Number(enAttente.adresse === tiers),
    }),
  );
} finally {
  await navigateur.close();
}
