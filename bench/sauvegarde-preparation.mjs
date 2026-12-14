// Sonde d’acceptation de la carte « Sauvegarder, restaurer et migrer le schéma » : avant la
// sauvegarde, la boîte se donne tout ce que seul Pli connaît. Un expéditeur refusé, un autre
// gardé dont le fil va dans « Répondre plus tard », un brouillon, un envoi accepté, et un
// fichier de « Mes fichiers » avec deux liens, l’un révoqué. La sonde écrit dans le fichier
// d’échange de l’exemple (`PLI_ECHANGE`), que la restauration épargne, de quoi les
// reconnaître ensuite, les jetons des liens compris.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { importer, lire as dossier, mesFichiers } from "./mes-fichiers-commun.mjs";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";
import { banc as boiteRedaction, gestes, recues } from "./redaction-commune.mjs";

const base = process.argv[2];
const echange = process.env.PLI_ECHANGE;
assert(echange, "La recette prête un fichier d’échange dans PLI_ECHANGE.");
const outil = fileURLToPath(new URL("./sauvegarde.py", import.meta.url));
const banc = (...args) =>
  execFileSync("python3", ["-B", outil, ...args], { encoding: "utf8" }).trim();
const boite = banc("boite");
const correspondant = boiteRedaction("boite");
const api = (route) => new URL(`/api/v1${route}`, base).href;
const OCTETS = Buffer.alloc(4096, "Inventaire du verger. ");
const OBJET_BROUILLON = "Brouillon à garder";
const OBJET_ENVOI = "Envoi déjà accepté";

async function attendre(lire, accepte, delai = 30000) {
  const fin = Date.now() + delai;
  let valeur;
  do {
    valeur = await lire();
    if (accepte(valeur)) return valeur;
    await pause(150);
  } while (Date.now() < fin);
  throw new Error(`Résultat attendu : ${JSON.stringify(valeur)}`);
}

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(15000);
  await connecter(page, base, boite, boite);
  const lire = async (route) => (await page.request.get(api(route))).json();

  // Deux nouveaux expéditeurs : l’un est refusé, l’autre gardé.
  const { refuse, garde } = JSON.parse(banc("livrer", boite));
  const decision = (adresse) =>
    lire(`/screener/decisions?${new URLSearchParams({ adresse })}`);
  for (const [adresse, choix] of [
    [refuse, "refuse"],
    [garde, "accepte"],
  ]) {
    const connue = await attendre(
      () => decision(adresse),
      (d) => d.etat === "en_attente",
    );
    const reponse = await page.request.post(api("/screener/decisions"), {
      data: {
        adresse,
        decision: choix,
        destination: "reception",
        revision_attendue: connue.revision,
      },
    });
    assert.ok(reponse.ok(), await reponse.text());
  }

  // Le fil gardé va dans « Répondre plus tard ».
  const fil = await attendre(
    async () => {
      const liste = await lire("/views/reception");
      return [...liste.nouveaux, ...liste.deja_vus].find(
        (f) => f.objet === "Récolte de pommes",
      );
    },
    Boolean,
  );
  const marque = randomUUID();
  const reponse = await page.request.post(api("/operations"), {
    data: {
      id: marque,
      type: "marquer_pile",
      pile: "repondre_plus_tard",
      vue: "reception",
      cibles: [fil.id],
    },
  });
  assert.equal(reponse.status(), 200, await reponse.text());
  await attendre(
    async () => (await lire(`/operations/${marque}`)).etat,
    (etat) => etat === "confirmee",
  );

  // Un brouillon enregistré, et un envoi que le serveur a accepté.
  const { bouton, ecrire, saisir, accepte } = gestes(page, boite);
  await ecrire(correspondant, OBJET_BROUILLON);
  await saisir("Brouillon d’avant la sauvegarde.");
  await bouton("Enregistrer").click();
  await page.waitForURL(/\/ecrire\/[0-9a-f-]{36}$/);
  const brouillon = page.url().split("/").pop();
  await ecrire(correspondant, OBJET_ENVOI);
  await saisir("Envoyé avant la sauvegarde.");
  await bouton("Envoyer").click();
  await accepte();
  await recues(correspondant, 1);

  // Un fichier de « Mes fichiers » et deux liens, dont l’un est révoqué.
  await mesFichiers(page, base);
  await importer(page, [
    { name: "inventaire.txt", mimeType: "text/plain", buffer: OCTETS },
  ]);
  const fichier = (await dossier(page, base)).entrees.find(
    (e) => e.nom === "inventaire.txt",
  ).id;
  const lien = async () =>
    (await page.request.post(api(`/files/${fichier}/links`), { data: { jours: 7 } })).json();
  const valable = await lien();
  const revoque = await lien();
  const revocation = await page.request.delete(
    api(`/files/${fichier}/links/${revoque.id}`),
  );
  assert.equal(revocation.status(), 204);

  writeFileSync(
    echange,
    JSON.stringify({
      boite,
      correspondant,
      refuse,
      fil: fil.id,
      brouillon,
      objet_envoi: OBJET_ENVOI,
      fichier,
      empreinte: createHash("sha256").update(OCTETS).digest("hex"),
      lien_valable: valable.chemin,
      lien_revoque: revoque.chemin,
    }),
  );
  console.log(JSON.stringify({ prepare: 1 }));
} finally {
  await navigateur.close();
}
