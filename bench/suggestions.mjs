import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const chemin = (nom) => fileURLToPath(new URL(nom, import.meta.url));
// Deux boîtes jetables. Chacune a reçu « Plan de visite » d’un correspondant qu’elle
// n’a jamais contacté ; le jeton de l’adresse distingue leurs correspondants.
const preparer = () =>
  execFileSync("python3", ["-B", chemin("./envoi.py"), "--preparer"], {
    encoding: "utf8",
  }).trim();
const boites = [preparer(), preparer()].map((adresse) => {
  const jeton = adresse.slice("envoi-".length, adresse.indexOf("@"));
  const de = (role) => `${role}-${jeton}@recette.test`;
  return { adresse, jeton, lea: de("lea"), refusee: de("refuse"), expediteur: de("correspondant") };
});
// Jeton d’administration et identifiants fictifs du seul service de recette.
const JETON = "jeton-fictif-acceptation";
const TEMOIN = { username: "alice@recette.test", password: "alice-test" };

// Le relais refuse chaque destinataire « refuse-… » et transmet les autres.
const relais = spawn("python3", ["-B", chemin("./relais_smtp.py")], {
  stdio: ["ignore", "pipe", "inherit"],
});
const [port] = await once(createInterface({ input: relais.stdout }), "line");

const navigateur = await ouvrirNavigateur();
try {
  const serveurs = new URL("/api/admin/v1/servers", base).href;
  const autorisation = { Authorization: `Bearer ${JETON}` };
  const admin = await navigateur.newPage();
  const catalogue = await (
    await admin.request.get(serveurs, { headers: autorisation })
  ).json();
  const { id, ...profil } = catalogue.servers.find((s) => s.active);
  const bascule = await admin.request.put(`${serveurs}/${id}`, {
    headers: autorisation,
    data: {
      profile: { ...profil, smtp: { ...profil.smtp, port: Number(port) } },
      credentials: TEMOIN,
    },
  });
  assert.equal(bascule.status(), 200, await bascule.text());

  async function ouvrir(boite) {
    const page = await navigateur.newPage({
      viewport: { width: 1280, height: 900 },
    });
    page.setDefaultTimeout(12000);
    await connecter(page, base, boite.adresse, boite.adresse, true);
    // La lettre du correspondant est connue avant toute suggestion.
    await page.locator("main [data-fil]", { hasText: "Plan de visite" }).waitFor();
    const bouton = (nom) => page.getByRole("button", { name: nom, exact: true });
    const champ = (nom) => page.getByLabel(nom, { exact: true });
    const etiquettes = (nom) =>
      page
        .getByRole("list", { name: `Destinataires ${nom}`, exact: true })
        .getByRole("listitem")
        .allTextContents();
    async function ecrire() {
      await page.getByRole("link", { name: "Écrire", exact: true }).click();
      await page.getByRole("heading", { name: "Écrire", level: 1 }).waitFor();
    }
    async function envoyer(destinataires, objet) {
      await ecrire();
      for (const [saisie, adresse] of destinataires) {
        await champ("À").fill(saisie);
        await champ("À").press("Enter");
        await bouton(`Corriger ${adresse}`).waitFor();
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
      // La rédaction se referme dès l’envoi : la lettre se suit par son reçu.
      const { id } = await poste.json();
      const fin = Date.now() + 30000;
      for (;;) {
        const recu = await (await page.request.get(new URL(`/api/v1/sends/${id}`, page.url()).href)).json();
        if (recu.etat === "accepte" || recu.etat === "classe") break;
        if (Date.now() > fin) throw new Error(`Envoi ${id} resté ${recu.etat}.`);
        await page.waitForTimeout(200);
      }
    }
    // Options proposées sous un champ pour une saisie, une fois la réponse rendue :
    // l’option attendue apparaît, ou la liste reste vide.
    async function proposees(nom, saisie, attendue) {
      // Comme chez HEY, Cc et Cci attendent « Cc/Cci » tant qu’ils sont vides.
      const copies = page.getByRole("button", { name: "Cc/Cci", exact: true });
      if (nom !== "À" && (await copies.count())) await copies.click();
      const [reponse] = await Promise.all([
        page.waitForResponse(
          (r) =>
            r.url().includes("/api/v1/recipients/suggest?") &&
            new URL(r.url()).searchParams.get("q") === saisie,
        ),
        champ(nom).fill(saisie),
      ]);
      assert.equal(reponse.status(), 200, await reponse.text());
      const options = page
        .getByRole("listbox", { name: `Suggestions ${nom}`, exact: true })
        .getByRole("option");
      await options
        .filter({ hasText: attendue })
        .first()
        .waitFor({ timeout: 3000 })
        .catch(() => undefined);
      return options.allTextContents();
    }
    // Échap ferme la liste ; le champ vidé ne laisse rien à valider en le quittant.
    async function effacer(nom) {
      await champ(nom).press("Escape");
      await champ(nom).fill("");
    }
    return { page, bouton, champ, etiquettes, ecrire, envoyer, proposees, effacer };
  }
  const compter = (options, texte) => options.filter((o) => o.includes(texte)).length;

  // Ma boîte écrit à Léa, acceptée, et à une adresse que le relais refuse.
  const [mienne, autre] = boites;
  const moi = await ouvrir(mienne);
  await moi.envoyer(
    [
      [`Léa Rivière <${mienne.lea}>`, mienne.lea],
      [mienne.refusee, mienne.refusee],
    ],
    "Visite du jardin",
  );
  // L’autre boîte écrit à sa propre Léa, puis cherche une Léa dans une nouvelle lettre.
  const voisine = await ouvrir(autre);
  await voisine.envoyer([[`Léa Martin <${autre.lea}>`, autre.lea]], "Atelier");
  await voisine.ecrire();
  const chezLautre = await voisine.proposees("À", "lea", autre.lea);
  assert.equal(compter(chezLautre, autre.lea), 1, chezLautre.join(" | "));
  const autre_boite = compter(chezLautre, mienne.jeton);

  await moi.ecrire();
  const a = compter(await moi.proposees("À", "riv", mienne.lea), mienne.lea);
  await moi.effacer("À");
  // Le jeton de ma boîte figure dans les trois adresses : seule Léa est proposée.
  const parJeton = await moi.proposees("À", mienne.jeton, mienne.lea);
  assert.equal(compter(parJeton, mienne.lea), 1, parJeton.join(" | "));
  const refuses = compter(parJeton, mienne.refusee);
  const expediteurs = compter(parJeton, mienne.expediteur);
  await moi.effacer("À");
  // Liste ouverte, Entrée sans suggestion surlignée garde l’adresse saisie.
  const inedite = "lea@recette.test";
  const ouverte = await moi.proposees("À", inedite, mienne.lea);
  assert.equal(compter(ouverte, mienne.lea), 1, ouverte.join(" | "));
  await moi.champ("À").press("Enter");
  await moi.bouton(`Corriger ${inedite}`).waitFor();
  const inedits = compter(await moi.etiquettes("À"), inedite);
  const cc = compter(await moi.proposees("Cc", "riv", mienne.lea), mienne.lea);
  await moi.effacer("Cc");
  const cci = compter(await moi.proposees("Cci", "riv", mienne.lea), mienne.lea);
  // Les flèches puis Entrée reprennent Léa avec son nom.
  await moi.champ("Cci").press("ArrowDown");
  await moi.champ("Cci").press("Enter");
  await moi.bouton(`Corriger ${mienne.lea}`).waitFor();
  const reprises = compter(await moi.etiquettes("Cci"), "Léa Rivière");

  console.log(
    JSON.stringify({
      a,
      cc,
      cci,
      reprises,
      refuses,
      expediteurs,
      autre_boite,
      inedits,
    }),
  );
} finally {
  await navigateur.close();
  relais.kill();
}
