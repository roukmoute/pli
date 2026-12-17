import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { setTimeout as pause } from "node:timers/promises";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";
import { lettrePartie } from "./redaction-commune.mjs";

const [base, reprise, auteur, envoi] = process.argv.slice(2);
const script = fileURLToPath(new URL("./envoi.py", import.meta.url));
const banc = (...args) =>
  execFileSync("python3", ["-B", script, ...args], { encoding: "utf8" }).trim();
const adresse = reprise ? auteur : banc("--preparer");
const suffixe = adresse.slice("envoi-".length);
const destinataire = "correspondant-" + suffixe;
const cachee = "prive-" + suffixe;
const sujet = "Re: Plan de visite";
const texte = "Voici notre réponse.";
const observ = (qui, dossier, objet) => JSON.parse(banc(qui, dossier, objet));
const navigateur = await ouvrirNavigateur();
const page = await navigateur.newPage();
page.setDefaultTimeout(12000);
const api = (chemin) => new URL("/api/v1" + chemin, base).href;
const bouton = (nom) => page.getByRole("button", { name: nom, exact: true });
async function attendre(lire, accepte) {
  const fin = Date.now() + 30000;
  let valeur;
  do {
    valeur = await lire();
    if (accepte(valeur)) return valeur;
    await pause(150);
  } while (Date.now() < fin);
  throw new Error(
    "Résultat attendu sur le banc de courrier : " + JSON.stringify(valeur),
  );
}
try {
  await connecter(page, base, adresse, adresse, true);
  if (!reprise) {
    const temoin = await page.request.put(api("/drafts/" + randomUUID()), {
      data: {
        version_attendue: 0,
        destinataires: { to: [], cc: [], bcc: [] },
        objet: "À conserver",
        texte: "Brouillon témoin",
        html: "<p>Brouillon témoin</p>",
      },
    });
    assert.equal(temoin.status(), 200);
    await page
      .locator("main [data-fil]", { hasText: "Plan de visite" })
      .click();
    await bouton("Répondre").click();
    await page.getByRole("textbox", { name: "Contenu du message" }).fill(texte);
    await bouton("Agrandir").click();
    // Comme chez HEY, Cc et Cci attendent « Cc/Cci ».
    await bouton("Cc/Cci").click();
    const cci = page.getByLabel("Cci", { exact: true });
    await cci.fill(cachee);
    await cci.press("Enter");
    const [piece] = await Promise.all([
      page.waitForResponse(
        (r) =>
          r.request().method() === "POST" && r.url().endsWith("/attachments"),
      ),
      page
        .locator('input[type="file"]')
        .setInputFiles({
          name: "plan.txt",
          mimeType: "text/plain",
          buffer: Buffer.from("Voici le plan.\n"),
        }),
    ]);
    assert.equal((await piece.json()).etat, "complete");
    let clics = 0;
    page.on("request", (r) => {
      if (r.method() === "POST" && r.url().endsWith("/send")) clics++;
    });
    const [poste] = await Promise.all([
      page.waitForResponse(
        (r) => r.request().method() === "POST" && r.url().endsWith("/send"),
      ),
      bouton("Envoyer").evaluate((b) => {
        b.click();
        b.click();
      }),
    ]);
    assert.equal(poste.status(), 202);
    const recu = await poste.json();
    const relecture = await page.request.post(poste.url(), {
      data: poste.request().postDataJSON(),
    });
    assert.equal(relecture.status(), 202);
    const rejoue = await relecture.json();
    await lettrePartie(page).waitFor();
    await attendre(
      () => observ(adresse, "Gesendet", sujet),
      (ms) => ms.length > 0,
    );
    console.log(
      JSON.stringify({ clics, recus: Number(rejoue.id === recu.id) }),
    );
  } else {
    await attendre(
      async () => (await page.request.get(api("/sends/" + envoi))).json(),
      (r) => r.etat === "classe",
    );
    const temoins = await attendre(
      () => observ(adresse, "Brouillons", ""),
      (ms) => ms.length === 1 && ms[0].objet === "À conserver",
    );
    const livres = observ(destinataire, "INBOX", sujet);
    const prives = observ(cachee, "INBOX", sujet);
    const copies = observ(adresse, "Gesendet", sujet);
    assert.equal(prives.length, 1);
    assert.deepEqual(copies[0].cci, [cachee]);
    assert.equal(copies[0].id, livres[0].id);
    assert.equal(livres[0].parent, "<initial-" + suffixe + ">");
    assert.equal(livres[0].references, livres[0].parent);
    assert.equal(livres[0].texte, texte);
    assert.equal(prives[0].id, livres[0].id);
    const liste = await (await page.request.get(api("/drafts"))).json();
    assert.deepEqual(
      liste.brouillons.map((b) => b.objet),
      ["À conserver"],
    );
    await page
      .locator("main [data-fil]", { hasText: "Plan de visite" })
      .click();
    const fil = await (
      await page.request.get(
        api("/threads/" + new URL(page.url()).pathname.split("/fil/")[1]),
      )
    ).json();
    console.log(
      JSON.stringify({
        livres: livres.length,
        copies: copies.length,
        cci: livres[0].cci.length,
        pieces: livres[0].pieces.filter((n) => n === "plan.txt").length,
        reponses: fil.filter((m) => m.objet === sujet).length,
        brouillons: temoins.length,
      }),
    );
  }
} finally {
  await navigateur.close();
}
