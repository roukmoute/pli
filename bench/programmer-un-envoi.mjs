// Sonde d’acceptation de « Programmer et annuler un envoi ». Elle programme un message
// pour demain, 9 h 30 à New York, lit l’échéance affichée dans la rédaction puis dans les
// envois en attente, l’annule, et programme un second message dans quelques secondes.
// Avec --reprendre, après le redémarrage du webmail : l’échéance gardée, puis la lettre
// reçue, pas avant son heure. La sonde rend ses observations en JSON.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";
import { banc, recues } from "./programmation.mjs";
import { gestes } from "./redaction-commune.mjs";

const [base, mode, connue] = process.argv.slice(2);
const reprise = mode === "--reprendre";
const boite = Number(reprise ? connue : banc("boite"));
const adresse = `programme-${boite}@recette.test`;
const correspondant = `destinataire-${boite}@recette.test`;
const FUSEAU = "America/New_York";
const HEURE = "09:30";
const LUE = /09:30 \(America\/New_York\)$/;
/** Secondes entre la programmation du second message et son échéance. */
const DANS = 12;

/** Instant Unix de l’heure murale dans le fuseau, d’après le décalage que donne Intl. */
function instantAttendu(jour, heure, fuseau) {
  const [annee, mois, date] = jour.split("-").map(Number);
  const [heures, minutes] = heure.split(":").map(Number);
  const murale = Date.UTC(annee, mois - 1, date, heures, minutes);
  const nom = new Intl.DateTimeFormat("en-US", {
    timeZone: fuseau,
    timeZoneName: "longOffset",
  })
    .formatToParts(murale)
    .find((p) => p.type === "timeZoneName").value;
  const [, signe, hh, mm] = nom.match(/^GMT([+-])(\d\d):(\d\d)$/);
  const decalage =
    (signe === "-" ? -1 : 1) * (Number(hh) * 60 + Number(mm)) * 60_000;
  return (murale - decalage) / 1000;
}

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({
    viewport: { width: 1280, height: 900 },
  });
  page.setDefaultTimeout(15000);
  await connecter(page, base, adresse, adresse);
  const route = (chemin) => new URL(`/api/v1${chemin}`, page.url()).href;
  const lire = async (chemin) => (await page.request.get(route(chemin))).json();
  const envoi = async (objet) =>
    (await lire("/sends")).envois.find((e) => e.objet === objet);
  const brouillon = async (objet) =>
    (await lire("/drafts")).brouillons.filter((b) => b.objet === objet);

  if (reprise) {
    // Juste après le redémarrage, le second message attend toujours son échéance.
    const programme = await envoi("À l’heure");
    const gardees = Number(
      programme?.etat === "en_attente" &&
        programme.fuseau === "Europe/Paris" &&
        programme.echeance > Date.now() / 1000,
    );
    await recues(correspondant, 1);
    await pause(500);
    const lettres = JSON.parse(banc("recus", correspondant));
    console.log(
      JSON.stringify({
        gardees,
        avant: lettres.filter((l) => l.arrivee < programme.echeance).length,
        recus: lettres.length,
      }),
    );
  } else {
    const { ecrire, saisir, bouton } = gestes(page, adresse);
    // Demain, 9 h 30 à New York, choisi dans la boîte de programmation.
    const jour = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    await ecrire(correspondant, "Pour demain");
    await saisir("À lire demain matin.");
    // Comme chez HEY, la flèche d’« Envoyer » propose d’envoyer plus tard.
    await bouton("Options d’envoi").click();
    await bouton("Plus tard, à une heure programmée…").click();
    const fenetre = page.getByRole("dialog", { name: "Programmer l’envoi" });
    await fenetre.getByLabel("Date", { exact: true }).fill(jour);
    await fenetre.getByLabel("Heure", { exact: true }).fill(HEURE);
    await fenetre
      .getByLabel("Fuseau horaire", { exact: true })
      .selectOption(FUSEAU);
    await fenetre.getByRole("button", { name: "Programmer l’envoi" }).click();
    const echeance = page.getByText(/^Envoi programmé pour le /);
    const affichee = LUE.test(await echeance.textContent());
    // Le serveur garde l’instant voulu et le fuseau choisi.
    const programme = await envoi("Pour demain");
    const juste =
      programme?.echeance === instantAttendu(jour, HEURE, FUSEAU) &&
      programme.fuseau === FUSEAU;
    // Les envois en attente montrent la même échéance, et l’annulent.
    await page.goto(new URL("/envois", base).href);
    const ligne = page
      .getByRole("list", { name: "Envois en attente" })
      .getByRole("listitem")
      .filter({ hasText: "Pour demain" });
    const listee = LUE.test(
      await ligne.getByText(/^Envoi programmé pour le /).textContent(),
    );
    await ligne.getByRole("button", { name: "Annuler l’envoi" }).click();
    await page
      .getByRole("list", { name: "Envois", exact: true })
      .getByRole("listitem")
      .filter({ hasText: "Pour demain" })
      .getByText("Annulé", { exact: true })
      .waitFor();
    const annule = await brouillon("Pour demain");
    const brouillons = Number(
      annule.length === 1 && annule[0].extrait.startsWith("À lire demain"),
    );
    // Le second message part dans quelques secondes, par la route du composeur.
    await ecrire(correspondant, "À l’heure");
    await saisir("Partie à l’heure dite.");
    await bouton("Enregistrer").click();
    let [second] = await brouillon("À l’heure");
    const fin = Date.now() + 10000;
    while (!second && Date.now() < fin) {
      await pause(150);
      [second] = await brouillon("À l’heure");
    }
    const reponse = await page.request.post(route(`/drafts/${second.id}/send`), {
      data: {
        operation: randomUUID(),
        version_attendue: second.version,
        echeance: Math.floor(Date.now() / 1000) + DANS,
        fuseau: "Europe/Paris",
      },
    });
    assert.equal(reponse.status(), 202, await reponse.text());
    console.log(
      JSON.stringify({
        boite,
        affichages: Number(juste && affichee) + Number(juste && listee),
        brouillons,
      }),
    );
  }
} finally {
  await navigateur.close();
}
