// Gestes communs aux sondes OpenPGP : boîtes jetables, clés d’essai, lettres reçues et
// requêtes du navigateur. Le correspondant déchiffre et vérifie avec OpenPGP.js, sans
// passer par le code du webmail.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const requireWeb = createRequire(
  new URL("../web/package.json", import.meta.url),
);
export const openpgp = requireWeb("openpgp");
const script = fileURLToPath(new URL("./openpgp.py", import.meta.url));
export const banc = (...args) =>
  execFileSync("python3", ["-B", script, ...args], { encoding: "utf8" }).trim();

/** Boîte jetable et son correspondant. */
export function boites() {
  const numero = banc("boite");
  return {
    adresse: `pgp-${numero}@recette.test`,
    correspondant: `correspondant-${numero}@recette.test`,
  };
}

/** Clés d’essai d’une adresse, protégées par une phrase. */
export async function cles(adresse, phrase) {
  const { privateKey, publicKey } = await openpgp.generateKey({
    userIDs: [{ email: adresse }],
    passphrase: phrase,
  });
  return { privee: privateKey, publique: publicKey, phrase };
}

/** Clé privée ouverte, pour signer ou déchiffrer côté correspondant. */
export async function ouverte(cle) {
  return openpgp.decryptKey({
    privateKey: await openpgp.readPrivateKey({ armoredKey: cle.privee }),
    passphrase: cle.phrase,
  });
}

/** Sources brutes reçues par l’adresse, une fois qu’il y en a au moins `nombre`. */
export async function sources(adresse, nombre, delai = 20000) {
  const fin = Date.now() + delai;
  let brutes = [];
  while (Date.now() < fin) {
    brutes = JSON.parse(banc("sources", adresse)).map((b) =>
      Buffer.from(b, "base64"),
    );
    if (brutes.length >= nombre) return brutes;
    await pause(200);
  }
  throw new Error(`Lettres attendues : ${brutes.length}`);
}

function avecFichier(octets, action) {
  const dossier = mkdtempSync(join(tmpdir(), "pli-pgp-"));
  try {
    const fichier = join(dossier, "lettre");
    writeFileSync(fichier, octets);
    return action(fichier);
  } finally {
    rmSync(dossier, { recursive: true, force: true });
  }
}

/** Remet une lettre brute à l’adresse, par le relais du banc. */
export const deposer = (adresse, brut) =>
  avecFichier(brut, (fichier) => banc("deposer", adresse, fichier));

/** Texte et pièces d’une entité MIME, lus par le parseur de Python. */
export const analyser = (octets) =>
  avecFichier(octets, (fichier) => JSON.parse(banc("analyser", fichier)));

/** Adresse et corps de chaque requête du navigateur, pour y chercher un secret. */
export function journal(page) {
  const requetes = [];
  page.on("request", (r) => requetes.push(`${r.url()}\n${r.postData() ?? ""}`));
  return requetes;
}

/** Fichiers JavaScript chargés par la page qui contiennent OpenPGP.js. */
export function suivreOpenpgp(page) {
  const fichiers = new Set();
  page.on("response", async (reponse) => {
    if (!new URL(reponse.url()).pathname.endsWith(".js")) return;
    const texte = await reponse.text().catch(() => "");
    if (texte.includes("OpenPGP.js")) fichiers.add(new URL(reponse.url()).pathname);
  });
  return fichiers;
}

/** Importe la clé privée de la boîte et la clé publique d’un correspondant, dans les Réglages. */
export async function garderCles(page, gestes, adresse, privee, publique) {
  await gestes.reglages();
  const groupe = page.getByRole("group", { name: `Clé privée · ${adresse}` });
  await groupe.getByLabel("Clé privée en armure ASCII").fill(privee.privee);
  await groupe.getByLabel("Phrase secrète", { exact: true }).fill(privee.phrase);
  await groupe.getByRole("button", { name: "Importer la clé privée" }).click();
  await groupe.getByText("Empreinte").waitFor();
  if (!publique) return;
  const publiques = page.getByRole("group", {
    name: "Clés publiques des correspondants",
  });
  await publiques.getByLabel("Clé publique en armure ASCII").fill(publique);
  await publiques.getByRole("button", { name: "Ajouter la clé publique" }).click();
  await publiques.getByRole("listitem").first().waitFor();
}

/** Saisit la phrase secrète demandée par le webmail. */
export async function phrase(page, secret) {
  const fenetre = page.getByRole("dialog", { name: "Phrase secrète" });
  await fenetre.getByLabel("Phrase secrète de votre clé privée").fill(secret);
  await fenetre.getByRole("button", { name: "Valider" }).click();
}
