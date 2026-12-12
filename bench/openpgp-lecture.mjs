// Sonde d’acceptation de la lecture OpenPGP : le correspondant envoie une lettre signée,
// la même altérée après signature, une lettre signée par une clé inconnue, et une lettre
// chiffrée et signée. Le lecteur dit l’état de chaque signature, puis déchiffre la
// dernière avec la phrase secrète de la boîte. La sonde rend ses observations en JSON.
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";
import {
  boites,
  cles,
  deposer,
  garderCles,
  openpgp,
  ouverte,
  phrase,
} from "./openpgp.mjs";
import { gestes } from "./redaction-commune.mjs";

const base = process.argv[2];
const { adresse, correspondant } = boites();
const [moi, lui, inconnu] = await Promise.all([
  cles(adresse, "phrase d’Alice"),
  cles(correspondant, "phrase de Bob"),
  cles("inconnu@recette.test", "autre"),
]);
const CRLF = "\r\n";

function lettre(objet, type, corps) {
  return Buffer.from(
    [
      `From: Bob <${correspondant}>`,
      `To: ${adresse}`,
      `Subject: ${objet}`,
      `Message-ID: <${crypto.randomUUID()}@recette.test>`,
      "MIME-Version: 1.0",
      `Content-Type: ${type}`,
      "",
      corps,
    ].join(CRLF),
    "utf8",
  );
}

/** Lettre signée par cette clé ; la partie signée peut changer après coup. */
async function signee(objet, cle, texte, alteree = texte) {
  const partie = (t) =>
    ["Content-Type: text/plain; charset=utf-8", "", t].join(CRLF);
  const signature = await openpgp.sign({
    message: await openpgp.createMessage({ binary: Buffer.from(partie(texte)) }),
    signingKeys: await ouverte(cle),
    detached: true,
  });
  return lettre(
    objet,
    'multipart/signed; micalg=pgp-sha256; protocol="application/pgp-signature"; boundary="b"',
    [
      "--b",
      partie(alteree),
      "--b",
      "Content-Type: application/pgp-signature",
      "",
      signature.trim().replace(/\r?\n/g, CRLF),
      "--b--",
      "",
    ].join(CRLF),
  );
}

async function chiffree(objet) {
  const interne = ["Content-Type: text/plain; charset=utf-8", "", "Le coffre s’ouvre avec 7788."].join(CRLF);
  const armure = await openpgp.encrypt({
    message: await openpgp.createMessage({ binary: Buffer.from(interne) }),
    encryptionKeys: await openpgp.readKey({ armoredKey: moi.publique }),
    signingKeys: await ouverte(lui),
  });
  return lettre(
    objet,
    'multipart/encrypted; protocol="application/pgp-encrypted"; boundary="c"',
    [
      "--c",
      "Content-Type: application/pgp-encrypted",
      "",
      "Version: 1",
      "--c",
      'Content-Type: application/octet-stream; name="encrypted.asc"',
      "",
      armure.trim().replace(/\r?\n/g, CRLF),
      "--c--",
      "",
    ].join(CRLF),
  );
}

for (const brut of [
  await signee("Signee", lui, "Rendez-vous à 9 h."),
  await signee("Alteree", lui, "Rendez-vous à 9 h.", "Rendez-vous à 10 h."),
  await signee("Inconnue", inconnu, "Je suis Bob, promis."),
  await chiffree("Chiffree"),
])
  deposer(adresse, brut);

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({
    viewport: { width: 1280, height: 900 },
  });
  page.setDefaultTimeout(20000);
  await connecter(page, base, adresse, adresse);
  const geste = gestes(page, adresse);
  await garderCles(page, geste, adresse, moi, lui.publique);
  await page.goto(new URL("/reception", base).href);
  const etats = { valides: 0, invalides: 0, absentes: 0, dechiffrees: 0 };
  const signature = page.locator("[data-etat]");
  async function ouvrir(objet) {
    await page.locator("main [data-fil]", { hasText: objet }).first().click();
  }
  async function compter() {
    const etat = await signature.first().getAttribute("data-etat");
    if (etat === "valide") etats.valides++;
    if (etat === "invalide") etats.invalides++;
    if (etat === "cle_absente") etats.absentes++;
  }
  for (const objet of ["Signee", "Alteree", "Inconnue"]) {
    await ouvrir(objet);
    await signature.first().waitFor();
    await compter();
    await page.goto(new URL("/reception", base).href);
  }
  await ouvrir("Chiffree");
  await page.getByRole("button", { name: "Déchiffrer" }).click();
  await phrase(page, moi.phrase);
  const cadre = page.locator("iframe[srcdoc]").first();
  await cadre.waitFor();
  const document = (await cadre.getAttribute("srcdoc")) ?? "";
  etats.dechiffrees = Number(
    document.includes("Le coffre s’ouvre avec 7788.") &&
      (await cadre.getAttribute("sandbox")) === "",
  );
  await compter();
  console.log(JSON.stringify(etats));
} finally {
  await navigateur.close();
}
