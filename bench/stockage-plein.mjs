// Le stockage se remplit pendant la saisie : l’interface le dit, et le texte part en ligne.
import { attendreDepot, connecter, ouvrirNavigateur } from "./navigateur.mjs";
import { attendreLignes, preparerBoite, simulerStockage } from "./stockage.mjs";

const base = process.argv[2];
const adresse = preparerBoite();
const navigateur = await ouvrirNavigateur();
const complet = "Début du texte, puis la suite écrite quand le stockage est plein";
try {
  const page = await navigateur.newPage();
  page.setDefaultTimeout(12000);
  await page.addInitScript(simulerStockage, {});
  await connecter(page, base, adresse, adresse, true);
  await page.getByRole("link", { name: "Écrire", exact: true }).click();
  const zone = page.getByRole("textbox", { name: "Contenu du message" });
  await page
    .getByRole("textbox", { name: "Objet", exact: true })
    .fill("Écrit sur un appareil plein");
  await zone.fill("Début du texte");
  await attendreLignes(page, (toutes) =>
    toutes.some((l) => l.groupe === "brouillon"),
  );
  await page.evaluate(() => {
    window.pliStockagePlein = true;
  });
  await zone.fill(complet);
  const annonce = page.getByText(/Le stockage de cet appareil est plein/);
  await annonce.waitFor();
  const annonces = await annonce.count();
  await page
    .getByRole("button", { name: "Enregistrer les brouillons en ligne" })
    .click();
  await page.getByText("Vos brouillons sont enregistrés en ligne.").waitFor();
  const id = new URL(page.url()).pathname.split("/").at(-1);
  await attendreDepot(page, id, 1, complet);
  const ecrit = await zone.innerText();
  console.log(
    JSON.stringify({ annonces, textes: Number(ecrit.trim() === complet) }),
  );
} finally {
  await navigateur.close();
}
