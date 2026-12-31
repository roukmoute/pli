// Sonde d’acceptation de la carte « Afficher les annonces en haut de l’écran, comme HEY » :
// en bureau comme sur téléphone, l’annonce d’un classement et l’encart d’un envoi
// paraissent en bulle, en haut de l’écran, sous la barre du haut et sans la chevaucher.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const adresse = execFileSync(
  "python3",
  ["-B", fileURLToPath(new URL("./barre-lettre.py", import.meta.url))],
  { encoding: "utf8" },
).trim();

const navigateur = await ouvrirNavigateur();
try {
  let classements = 0;
  let envois = 0;
  let chevauchements = 0;
  for (const [width, height, objet] of [
    [1440, 900, "Réunion de rentrée"],
    [390, 844, "Fête des voisins"],
  ]) {
    const page = await navigateur.newPage({ viewport: { width, height } });
    page.setDefaultTimeout(15000);
    await connecter(page, base, adresse, adresse, false, { delaiAnnulation: 10 });
    const barre = await page.locator("header").first().boundingBox();
    const bas = barre.y + barre.height;
    // En haut : sous la barre, dans le premier tiers de l’écran.
    const enHaut = async (bulle) => {
      const { y, height: haut } = await bulle.boundingBox();
      chevauchements += Number(y < bas);
      return Number(y >= bas && y + haut < height / 3);
    };
    const bouton = (nom) => page.getByRole("button", { name: nom, exact: true });

    // Classé depuis le menu Plus de sa lettre, le fil s’annonce en bulle.
    await page.locator("main [data-fil]", { hasText: objet }).click();
    await page.getByRole("heading", { name: objet, level: 1 }).waitFor();
    await bouton("Plus").click();
    await bouton("Classer…").click();
    await bouton("Classer dans les Justificatifs").click();
    const annonce = page.locator("[data-bulles] aside", { hasText: "classé" });
    await annonce.waitFor();
    classements += await enHaut(annonce);
    if (process.env.PLI_CAPTURE_BULLES)
      await page.screenshot({ path: `${process.env.PLI_CAPTURE_BULLES}-${width}-classement.png` });
    await annonce.getByRole("button", { name: "Fermer l’annonce" }).click();

    // Envoyée, une lettre rend la page d’origine, où son encart décompte en bulle.
    await page.goto(new URL("/ecrire", base).href);
    const destinataire = page.getByLabel("À", { exact: true });
    await destinataire.fill(adresse);
    await destinataire.press("Enter");
    await bouton(`Corriger ${adresse}`).waitFor();
    await page.getByRole("textbox", { name: "Objet" }).fill(`Bulle ${width}`);
    await page
      .getByRole("textbox", { name: "Contenu du message" })
      .fill("Une lettre pour voir la bulle.");
    await bouton("Envoyer").click();
    const suivi = page.locator("[data-bulles] [data-suivi-envoi]");
    await suivi.getByRole("timer").waitFor();
    envois += await enHaut(suivi);
    if (process.env.PLI_CAPTURE_BULLES)
      await page.screenshot({ path: `${process.env.PLI_CAPTURE_BULLES}-${width}-envoi.png` });
    await suivi.getByRole("button", { name: "Annuler l’envoi" }).click();
    await page.close();
  }
  console.log(JSON.stringify({ classements, envois, chevauchements }));
} finally {
  await navigateur.close();
}
