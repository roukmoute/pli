// Sonde d’acceptation de la carte « Gérer « Mes fichiers » et leur quota » : sous un quota
// d’un Mio presque rempli, une pièce jointe trop lourde est refusée. La rédaction dit
// l’espace nécessaire et l’espace libre, et le brouillon garde son objet et son texte.
import { setTimeout as pause } from "node:timers/promises";
import { banc, entrer, importer, mesFichiers } from "./mes-fichiers-commun.mjs";
import { ouvrirNavigateur } from "./navigateur.mjs";
import { gestes } from "./redaction-commune.mjs";

const base = process.argv[2];
const { adresse } = banc("boite");
const KIO = 1024;

const navigateur = await ouvrirNavigateur();
try {
  const page = await entrer(navigateur, base, adresse);
  await mesFichiers(page, base);
  // 924 Kio rangés : il reste 100 Kio sur le quota d’un Mio de cette recette.
  await importer(page, [
    { name: "archive.bin", mimeType: "application/octet-stream", buffer: Buffer.alloc(924 * KIO, 7) },
  ]);

  const { bouton, ecrire, saisir } = gestes(page, adresse);
  await ecrire("atelier@recette.test", "Garder le brouillon");
  await saisir("Texte à garder.");
  await bouton("Enregistrer").click();
  await page.waitForURL(/\/ecrire\/[0-9a-f-]{36}$/);
  const lecture = new URL(`/api/v1/drafts/${page.url().split("/").pop()}`, base).href;
  for (let fin = Date.now() + 15000; ; ) {
    const reponse = await page.request.get(lecture);
    if (reponse.ok() && (await reponse.json()).texte.includes("Texte à garder.")) break;
    if (Date.now() > fin) throw new Error("Le brouillon n’a pas été enregistré.");
    await pause(100);
  }
  const [choix] = await Promise.all([
    page.waitForEvent("filechooser"),
    bouton("Joindre un fichier").click(),
  ]);
  await choix.setFiles([{ name: "photo.jpg", mimeType: "image/jpeg", buffer: Buffer.alloc(200 * KIO, 1) }]);
  const ligne = page.getByRole("list", { name: "Pièces jointes" }).getByRole("listitem");
  const refus = ligne.getByText(/^Espace insuffisant\./);
  await refus.waitFor();
  const dit = Number((await refus.textContent()) === "Espace insuffisant. Nécessaire : 200 ko · libre : 100 ko");

  // Relu, le brouillon a gardé son objet et son texte, sans la pièce refusée.
  await page.reload();
  const objet = page.getByRole("textbox", { name: "Objet", exact: true });
  await objet.waitFor();
  const corps = await page.getByRole("textbox", { name: "Contenu du message" }).innerText();
  const garde = Number((await objet.inputValue()) === "Garder le brouillon" && corps.includes("Texte à garder."));
  const pieces = (await (await page.request.get(lecture)).json()).pieces.length;
  console.log(JSON.stringify({ dit, garde, pieces }));
} finally {
  await navigateur.close();
}
