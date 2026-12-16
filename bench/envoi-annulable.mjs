// Sonde d’acceptation de la carte « Revenir à la liste après l’envoi, avec Annuler » :
// sans réglage, une lettre envoyée se retient dix secondes. « Envoyer » rend la Réception,
// où l’encart décompte le délai et propose « Annuler l’envoi », qui rouvre le brouillon
// intact. Envoyée de nouveau, la lettre part au bout du délai ; l’encart l’annonce, puis
// s’efface. La sonde rend ses observations en JSON.
import { setTimeout as pause } from "node:timers/promises";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";
import { banc, recues } from "./programmation.mjs";
import { gestes } from "./redaction-commune.mjs";

const base = process.argv[2];
const boite = Number(banc("boite"));
const adresse = `programme-${boite}@recette.test`;
const correspondant = `destinataire-${boite}@recette.test`;
const TEXTE = "Partie après le délai par défaut.";
// Un délai de dix secondes, lu juste après le clic.
const DECOMPTE = /^Envoi dans ([7-9]|10) s$/;

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(15000);
  // Cette sonde garde le délai par défaut de la boîte.
  await connecter(page, base, adresse, adresse, false, { delaiAnnulation: null });
  const { ecrire, saisir, bouton, corps } = gestes(page, adresse);
  const reception = page.getByRole("heading", { name: "Réception", level: 1 });
  const decompte = page.getByRole("timer");
  const enReception = () => Number(new URL(page.url()).pathname === "/reception");

  await ecrire(correspondant, "Lettre retenue");
  await saisir(TEXTE);
  await bouton("Envoyer").click();
  await reception.waitFor();
  let retours = enReception();
  let decomptes = Number(DECOMPTE.test(await decompte.textContent()));
  // Annulé depuis la Réception, l’envoi rouvre son brouillon, modifiable et intact.
  await bouton("Annuler l’envoi").click();
  await page.getByText("Envoi annulé. Le brouillon reste modifiable.", { exact: true }).waitFor();
  const rouvertures = Number(
    new URL(page.url()).pathname.startsWith("/ecrire/") && (await corps.textContent()).includes(TEXTE),
  );
  // Le délai passé, la lettre annulée n’est toujours pas partie.
  await pause(11000);
  const annules = JSON.parse(banc("recus", correspondant)).length;

  await bouton("Envoyer").click();
  await reception.waitFor();
  retours += enReception();
  decomptes += Number(DECOMPTE.test(await decompte.textContent()));
  await recues(correspondant, 1, 30000);
  // Partie, la lettre s’annonce dans l’encart, qui s’efface ensuite.
  const annonce = page.getByText("Message envoyé.", { exact: true });
  const confirmations = await annonce
    .waitFor({ timeout: 20000 })
    .then(() => annonce.waitFor({ state: "detached", timeout: 20000 }))
    .then(
      () => 1,
      () => 0,
    );
  const toutes = JSON.parse(banc("recus", correspondant));
  console.log(
    JSON.stringify({ retours, decomptes, rouvertures, annules, confirmations, recus: toutes.length }),
  );
} finally {
  await navigateur.close();
}
