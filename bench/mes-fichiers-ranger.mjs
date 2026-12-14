// Sonde d’acceptation de la carte « Gérer « Mes fichiers » et leur quota » : importer un
// fichier, le renommer, le ranger dans un dossier, le télécharger puis le supprimer, en
// suivant l’espace utilisé du compte.
import { readFile } from "node:fs/promises";
import { banc, entrer, importer, lire, mesFichiers } from "./mes-fichiers-commun.mjs";
import { ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const { adresse } = banc("boite");
// 2 048 octets exactement : l’apostrophe typographique compte trois octets en UTF-8.
const OCTETS = Buffer.alloc(2048, "Rapport de l’atelier. ");

const navigateur = await ouvrirNavigateur();
try {
  const page = await entrer(navigateur, base, adresse);
  await mesFichiers(page, base);
  await importer(page, [{ name: "rapport.txt", mimeType: "text/plain", buffer: OCTETS }]);
  const importe = (await lire(page, base)).espace.utilise;

  await page.getByLabel("Nom du dossier").fill("Rapports");
  await page.getByRole("button", { name: "Nouveau dossier" }).click();
  await page.getByRole("button", { name: "Rapports", exact: true }).waitFor();
  await page.getByRole("button", { name: "Renommer rapport.txt" }).click();
  await page.getByLabel("Nouveau nom").fill("rapport final.txt");
  await page.getByRole("button", { name: "Renommer", exact: true }).click();
  await page.getByText("Renommé en rapport final.txt", { exact: true }).waitFor();
  const dossier = (await lire(page, base)).entrees.find((e) => e.nom === "Rapports");
  await page.getByLabel("Déplacer vers rapport final.txt").selectOption(dossier.id);
  await page.getByText("Déplacé : rapport final.txt", { exact: true }).waitFor();
  // Le fichier paraît dans le dossier ouvert, et l’API l’y range aussi.
  await page.getByRole("button", { name: "Rapports", exact: true }).click();
  await page.getByRole("button", { name: "Télécharger rapport final.txt" }).waitFor();
  const range = Number(
    (await lire(page, base, dossier.id)).entrees.some((e) => e.nom === "rapport final.txt"),
  );

  const [telechargement] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Télécharger rapport final.txt" }).click(),
  ]);
  const recu = await readFile(await telechargement.path());
  const identique = Number(
    recu.equals(OCTETS) && telechargement.suggestedFilename() === "rapport final.txt",
  );

  await page.getByRole("button", { name: "Supprimer rapport final.txt" }).click();
  await page.getByRole("button", { name: "Supprimer définitivement" }).click();
  await page.getByText("Ce dossier est vide.", { exact: true }).waitFor();
  const apres = (await lire(page, base)).espace.utilise;
  console.log(JSON.stringify({ importe, identique, range, apres }));
} finally {
  await navigateur.close();
}
