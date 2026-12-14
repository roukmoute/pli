// Sonde d’acceptation de la carte « Joindre un fichier d’un service connecté » : un brouillon
// reçoit un fichier de kDrive, puis Infomaniak révoque l’accès. Le sélecteur rouvert le dit
// et ne propose plus rien ; le brouillon garde son objet, son texte et sa pièce, et les
// Réglages disent la révocation.
import { banc, entrer, lier, piloter, reglages, selecteur } from "./kdrive-commun.mjs";
import { ouvrirNavigateur } from "./navigateur.mjs";
import { gestes } from "./redaction-commune.mjs";

const boite = banc("boite");
const correspondant = banc("boite");
const OBJET = "Brouillon kDrive";
const TEXTE = "Texte gardé.";

const navigateur = await ouvrirNavigateur();
try {
  const page = await entrer(navigateur, boite.adresse);
  await lier(page, boite.adresse);
  const { bouton, ecrire, saisir } = gestes(page, boite.adresse);
  await ecrire(correspondant.adresse, OBJET);
  await saisir(TEXTE);
  let choix = await selecteur(page);
  // La racine montre deux éléments par page : les notes sont sur la suivante.
  await choix.getByRole("button", { name: "Afficher la suite", exact: true }).click();
  await choix.getByRole("button", { name: "notes.txt", exact: true }).click();
  const jointes = page.getByRole("list", { name: "Pièces jointes" });
  await jointes.getByText("Jointe", { exact: true }).waitFor();
  await bouton("Enregistrer").click();
  await page.waitForURL(/\/ecrire\/[0-9a-f-]{36}$/);
  const id = page.url().split("/").pop();

  await piloter({ revoque: true });
  choix = await selecteur(page);
  const alerte = choix.getByRole("alert");
  await alerte.waitFor();
  const revoque = Number(
    (await alerte.textContent()) ===
      "L’accès à ce kDrive est révoqué : liez-le de nouveau dans les Réglages.",
  );
  const vide = Number(
    (await choix.getByRole("list", { name: "Contenu du dossier kDrive" }).count()) === 0,
  );
  await choix.getByRole("button", { name: "Annuler", exact: true }).click();

  const brouillon = await (
    await page.request.get(new URL(`/api/v1/drafts/${id}`, page.url()).href)
  ).json();
  const garde = brouillon.objet === OBJET && brouillon.texte.includes(TEXTE);
  const pieces = garde ? brouillon.pieces.length : -1;
  const section = await reglages(page, boite.adresse);
  const reglagesRevoques = Number(
    (await section.getByRole("alert").textContent()) ===
      "Infomaniak a révoqué l’accès à ce kDrive : liez-le de nouveau pour en joindre des fichiers.",
  );
  console.log(JSON.stringify({ revoque, vide, pieces, reglages: reglagesRevoques }));
} finally {
  await navigateur.close();
}
