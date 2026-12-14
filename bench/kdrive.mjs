// Sonde d’acceptation de la carte « Joindre un fichier d’un service connecté » : une boîte lie
// son kDrive dans les Réglages, qui montrent le kDrive lié et ses autorisations, puis joint
// le devis de ce kDrive à un nouveau message. Le correspondant reçoit le devis intact.
import { banc, devisKdrive, empreinte, entrer, lier, selecteur } from "./kdrive-commun.mjs";
import { recues } from "./mes-fichiers-commun.mjs";
import { ouvrirNavigateur } from "./navigateur.mjs";
import { gestes } from "./redaction-commune.mjs";

const boite = banc("boite");
const correspondant = banc("boite");

const navigateur = await ouvrirNavigateur();
try {
  const page = await entrer(navigateur, boite.adresse);
  const section = await lier(page, boite.adresse);
  const texte = await section.textContent();
  const lie = Number(
    texte.includes("(n° 777)") &&
      texte.includes(
        "Autorisations accordées : parcourir les dossiers et télécharger les fichiers de ce kDrive.",
      ) &&
      texte.includes("Infomaniak accorde l’accès à ce kDrive."),
  );

  const { bouton, ecrire, saisir, accepte } = gestes(page, boite.adresse);
  await ecrire(correspondant.adresse, "Devis de kDrive");
  await saisir("Voici le devis.");
  const choix = await selecteur(page);
  await choix.getByRole("button", { name: "Dossier Documents" }).click();
  await choix.getByRole("button", { name: "devis-kdrive.pdf", exact: true }).click();
  const jointes = page.getByRole("list", { name: "Pièces jointes" });
  await jointes.getByText("Jointe", { exact: true }).waitFor();
  await bouton("Envoyer").click();
  await accepte();

  const lettres = await recues(correspondant.adresse, 1);
  const identique = Number(
    lettres.length === 1 &&
      lettres[0].pieces.length === 1 &&
      lettres[0].pieces[0].nom === "devis-kdrive.pdf" &&
      lettres[0].pieces[0].empreinte === empreinte(devisKdrive()),
  );
  console.log(JSON.stringify({ lie, recues: lettres.length, identique }));
} finally {
  await navigateur.close();
}
