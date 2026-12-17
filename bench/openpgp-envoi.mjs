// Sonde d’acceptation de « Signer, vérifier et chiffrer avec OpenPGP » : la boîte garde sa
// clé privée et la clé publique de son correspondant, puis envoie une lettre signée et
// chiffrée, avec une pièce. Le correspondant la déchiffre et vérifie la signature avec
// OpenPGP.js. La sonde relève aussi les fichiers chargés et les requêtes du navigateur.
import { setTimeout as pause } from "node:timers/promises";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";
import {
  analyser,
  boites,
  cles,
  garderCles,
  journal,
  openpgp,
  ouverte,
  phrase,
  sources,
  suivreOpenpgp,
} from "./openpgp.mjs";
import { gestes } from "./redaction-commune.mjs";

const base = process.argv[2];
const { adresse, correspondant } = boites();
const [moi, lui] = await Promise.all([
  cles(adresse, "phrase d’Alice"),
  cles(correspondant, "phrase de Bob"),
]);
const TEXTE = "Le code du portail est 4521.";
const PIECE = "Plan secret du portail";

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({
    viewport: { width: 1280, height: 900 },
  });
  page.setDefaultTimeout(20000);
  const requetes = journal(page);
  const charges = suivreOpenpgp(page);
  await connecter(page, base, adresse, adresse);
  // Le chargement initial ne contient pas OpenPGP.js.
  await pause(800);
  const initial = charges.size;
  const geste = gestes(page, adresse);
  await garderCles(page, geste, adresse, moi, lui.publique);

  await geste.ecrire(correspondant, "Lettre scellée");
  await geste.saisir(TEXTE);
  const [piece] = await Promise.all([
    page.waitForResponse(
      (r) => r.request().method() === "POST" && r.url().endsWith("/attachments"),
    ),
    page.locator('input[type="file"]').setInputFiles({
      name: "plan.txt",
      mimeType: "text/plain",
      buffer: Buffer.from(PIECE),
    }),
  ]);
  if ((await piece.json()).etat !== "complete") throw new Error("Pièce incomplète");
  // Signer et chiffrer se règlent dans « Plus d’options ».
  await page.getByRole("button", { name: "Plus d’options", exact: true }).click();
  await page.getByRole("checkbox", { name: "Signer", exact: true }).check();
  await page.getByRole("checkbox", { name: "Chiffrer", exact: true }).check();
  await page.keyboard.press("Escape");
  await geste.bouton("Envoyer").click();
  await phrase(page, moi.phrase);
  await geste.accepte();

  // Le correspondant déchiffre la lettre et vérifie sa signature, sans le webmail.
  const [brut] = await sources(correspondant, 1);
  const source = brut.toString("latin1");
  const armure = source.match(
    /-----BEGIN PGP MESSAGE-----[\s\S]+?-----END PGP MESSAGE-----/,
  )[0];
  const { data, signatures } = await openpgp.decrypt({
    message: await openpgp.readMessage({ armoredMessage: armure }),
    decryptionKeys: await ouverte(lui),
    verificationKeys: await openpgp.readKey({ armoredKey: moi.publique }),
    format: "binary",
  });
  const lettre = analyser(Buffer.from(data));
  const valides = await signatures[0].verified.then(
    () => 1,
    () => 0,
  );
  const cle = moi.privee.split("\n").find((l) => l.length > 40) ?? moi.privee;
  console.log(
    JSON.stringify({
      initial,
      separes: charges.size,
      fuites: requetes.filter(
        (r) => r.includes(cle) || r.includes("PRIVATE KEY") || r.includes(moi.phrase),
      ).length,
      textes: Number(lettre.texte.includes(TEXTE)),
      pieces: Number(
        lettre.pieces.some(
          (p) =>
            p.nom === "plan.txt" &&
            Buffer.from(p.contenu, "base64").toString() === PIECE,
        ),
      ),
      valides,
      // Une phrase avec espaces : l’armure, les en-têtes et les séparateurs
      // peuvent contenir « 4521 » par hasard, jamais « portail est 4521 ».
      clairs: Number(
        source.includes("portail est 4521") || source.includes(PIECE),
      ),
    }),
  );
} finally {
  await navigateur.close();
}
