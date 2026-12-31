// Sonde d’acceptation de la carte « Gérer « Mes fichiers » et leur quota » : une pièce reçue
// est conservée dans « Mes fichiers », puis jointe à un nouveau message. L’original est
// renommé puis supprimé avant l’envoi : la pièce envoyée garde le contenu d’origine.
import { banc, entrer, mesFichiers, recues } from "./mes-fichiers-commun.mjs";
import { decrire, observerChargement, ouvrirNavigateur } from "./navigateur.mjs";
import { gestes } from "./redaction-commune.mjs";

const base = process.argv[2];
const boite = banc("boite");
const correspondant = banc("boite");

const navigateur = await ouvrirNavigateur();
try {
  const page = await entrer(navigateur, base, boite.adresse);
  const chargement = observerChargement(page);
  await page.locator("[data-fil]", { hasText: "Devis de l’atelier" }).click();
  await page
    .getByRole("button", { name: "Conserver une copie dans Mes fichiers : devis.pdf" })
    .click();
  await page.getByRole("link", { name: "Copie conservée dans Mes fichiers : devis.pdf" }).click();
  await page.getByRole("navigation", { name: "Chemin du dossier" }).waitFor();

  // La vue d’ensemble et la bibliothèque donnent accès à la même copie.
  let acces = 0;
  for (const [name, chemin] of [
    ["Tous les fichiers", "/fichiers"],
    ["Mes fichiers", "/fichiers/mes-fichiers"],
  ]) {
    await page.getByRole("button", { name: "Menu", exact: true }).click();
    const menu = page.getByRole("dialog", { name: "Menu" });
    await menu.getByRole("link", { name, exact: true }).click();
    await page.waitForURL((url) => url.pathname === chemin);
    const copies = page.getByRole("region", { name: "Mes fichiers", exact: true });
    await copies.getByRole("button", { name: "Aperçu devis.pdf", exact: true }).click();
    const lecteur = page.getByRole("dialog", { name: "devis.pdf", exact: true });
    const cadre = lecteur.getByTitle("Aperçu de devis.pdf");
    await cadre.waitFor();
    acces += await cadre.count();
    await lecteur.getByRole("button", { name: "Fermer l’aperçu" }).click();
    await lecteur.waitFor({ state: "hidden" });
  }

  // Un nouveau message joint la copie, choisie dans « Mes fichiers ».
  const { bouton, ecrire, saisir, accepte } = gestes(page, boite.adresse);
  await ecrire(correspondant.adresse, "Devis transmis");
  await saisir("Voici le devis.");
  await bouton("Plus d’options").click();
  await bouton("Joindre depuis Mes fichiers").click();
  const choix = page.getByRole("dialog", { name: "Joindre depuis Mes fichiers" });
  await choix.getByRole("button", { name: "devis.pdf", exact: true }).click();
  const jointes = page.getByRole("list", { name: "Pièces jointes" });
  await decrire(chargement, jointes.getByText("Jointe", { exact: true }).waitFor());

  // Dans un autre onglet, l’original est renommé, puis supprimé.
  const onglet = await page.context().newPage();
  await mesFichiers(onglet, base);
  await onglet.getByRole("button", { name: "Renommer devis.pdf" }).click();
  await onglet.getByLabel("Nouveau nom").fill("devis renommé.pdf");
  await onglet.getByRole("button", { name: "Renommer", exact: true }).click();
  await onglet.getByText("Renommé en devis renommé.pdf", { exact: true }).waitFor();
  await onglet.getByRole("button", { name: "Supprimer devis renommé.pdf" }).click();
  await onglet.getByRole("button", { name: "Supprimer définitivement" }).click();
  await onglet.getByText("Ce dossier est vide.", { exact: true }).waitFor();
  await onglet.close();

  await bouton("Envoyer").click();
  await accepte();
  const lettres = await recues(correspondant.adresse, 1);
  const identique = Number(
    lettres.length === 1 &&
      lettres[0].pieces.length === 1 &&
      lettres[0].pieces[0].nom === "devis.pdf" &&
      lettres[0].pieces[0].empreinte === boite.empreinte,
  );
  console.log(JSON.stringify({ recues: lettres.length, identique, acces }));
} finally {
  await navigateur.close();
}
