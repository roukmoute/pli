// Sonde d’acceptation de la carte « Joindre un fichier d’un service connecté » : kDrive tombe
// en panne. Le message reçu se lit, un nouveau message s’écrit et s’enregistre, et seul le
// sélecteur de kDrive dit la panne.
import { banc, entrer, lier, piloter, selecteur } from "./kdrive-commun.mjs";
import { ouvrirNavigateur } from "./navigateur.mjs";
import { gestes } from "./redaction-commune.mjs";

const boite = banc("boite");
const correspondant = banc("boite");

const navigateur = await ouvrirNavigateur();
try {
  const page = await entrer(navigateur, boite.adresse);
  await lier(page, boite.adresse);
  await piloter({ panne: true });

  await page.goto(new URL("/reception", page.url()).href);
  await page.locator("[data-fil]", { hasText: "Devis de l’atelier" }).click();
  // Le corps de la lettre s’affiche dans un cadre isolé.
  await page.frameLocator("main iframe").last().getByText("Voici le devis.").waitFor();
  const lecture = 1;

  const { bouton, ecrire, saisir } = gestes(page, boite.adresse);
  await ecrire(correspondant.adresse, "Pendant la panne");
  await saisir("Rédigé pendant la panne de kDrive.");
  await bouton("Enregistrer").click();
  await page.waitForURL(/\/ecrire\/[0-9a-f-]{36}$/);
  const id = page.url().split("/").pop();
  const brouillon = await (
    await page.request.get(new URL(`/api/v1/drafts/${id}`, page.url()).href)
  ).json();
  const redaction = Number(brouillon.texte.includes("Rédigé pendant la panne de kDrive."));

  const choix = await selecteur(page);
  const alerte = choix.getByRole("alert");
  await alerte.waitFor();
  const alertes = await page.getByRole("alert").allTextContents();
  const panne = Number(
    (await alerte.textContent()) === "kDrive ne répond pas : réessayez dans un instant." &&
      alertes.length === 1,
  );
  console.log(JSON.stringify({ lecture, redaction, panne }));
} finally {
  await navigateur.close();
}
