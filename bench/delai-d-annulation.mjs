// Sonde d’acceptation du délai d’annulation : réglé à cinq secondes, il retient un envoi
// immédiat. Annulé pendant le décompte, l’envoi ne part pas ; envoyé de nouveau, il part
// une fois le délai écoulé. La sonde rend ses observations en JSON.
import { setTimeout as pause } from "node:timers/promises";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";
import { banc, recues } from "./programmation.mjs";
import { gestes } from "./redaction-commune.mjs";

const base = process.argv[2];
const boite = Number(banc("boite"));
const adresse = `programme-${boite}@recette.test`;
const correspondant = `destinataire-${boite}@recette.test`;
const DECOMPTE = /^Envoi dans [1-5] s$/;

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({
    viewport: { width: 1280, height: 900 },
  });
  page.setDefaultTimeout(15000);
  await connecter(page, base, adresse, adresse);
  const { ecrire, saisir, bouton, reglages, enregistrerReglages } = gestes(
    page,
    adresse,
  );
  await reglages();
  await page
    .getByLabel("Délai d’annulation après Envoyer", { exact: true })
    .selectOption("5");
  await enregistrerReglages();

  await ecrire(correspondant, "Avec délai");
  await saisir("Partie une fois le délai écoulé.");
  const decompte = page.getByRole("timer");
  await bouton("Envoyer").click();
  let decomptes = Number(DECOMPTE.test(await decompte.textContent()));
  // Annulé pendant le décompte, l’envoi ne part pas, même une fois le délai passé.
  await bouton("Annuler l’envoi").click();
  await page
    .getByText("Envoi annulé. Le brouillon reste modifiable.", { exact: true })
    .waitFor();
  await pause(7000);
  const annules = JSON.parse(banc("recus", correspondant)).length;
  // Envoyé de nouveau, il attend la fin du délai. L’heure d’arrivée se lit à la seconde.
  const clic = Date.now() / 1000;
  await bouton("Envoyer").click();
  decomptes += Number(DECOMPTE.test(await decompte.textContent()));
  const lettres = await recues(correspondant, 1);
  await pause(500);
  const toutes = JSON.parse(banc("recus", correspondant));
  console.log(
    JSON.stringify({
      decomptes,
      annules,
      attentes: Number(lettres[0].arrivee - clic >= 4),
      recus: toutes.length,
    }),
  );
} finally {
  await navigateur.close();
}
