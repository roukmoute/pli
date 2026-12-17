// Sonde d’acceptation de la carte « Refaire la rédaction et l’envoi comme HEY » : une seule
// barre d’envoi tient sur une ligne en bureau. « Plus d’options » réunit modèles, lien de
// partage, Mes fichiers, signature et chiffrement ; la flèche d’« Envoyer » ouvre la
// programmation ; « Cc/Cci » ouvre les copies ; « A » montre la mise en forme ; rien ne
// déborde sur téléphone.
import { debordements } from "./mobile.mjs";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const PRINCIPALES = [
  "Envoyer",
  "Options d’envoi",
  "Enregistrer",
  "Joindre un fichier",
  "Mise en forme",
  "Plus d’options",
];

const navigateur = await ouvrirNavigateur();
try {
  const mesures = {};
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ]) {
    const page = await navigateur.newPage({ viewport: { width, height } });
    page.setDefaultTimeout(15000);
    await connecter(page, base, "alice@recette.test", "alice-test");
    await page.goto(new URL("/ecrire", base).href);
    await page.getByLabel("À", { exact: true }).waitFor();
    // L’éditeur se charge à part : la barre ne bouge plus une fois le corps prêt.
    await page.getByRole("textbox", { name: "Contenu du message" }).waitFor();
    const bouton = (nom) => page.getByRole("button", { name: nom, exact: true });
    if (width === 390) {
      mesures.debordements = (await debordements(page)).length;
      await page.close();
      continue;
    }
    // La barre : six commandes visibles, sur une seule ligne.
    const barre = page.locator("[data-barre-envoi]");
    const hauts = new Set();
    let principales = 0;
    for (const nom of PRINCIPALES) {
      const commande = barre.getByRole("button", { name: nom, exact: true });
      if (await commande.isVisible()) {
        principales += 1;
        // Une même ligne : des centres à moins de 15 px les uns des autres.
        const { y, height: haut } = await commande.boundingBox();
        hauts.add(Math.round((y + haut / 2) / 30));
      }
    }
    mesures.principales = principales;
    mesures.lignes = hauts.size;

    // « Plus d’options » : boutons et cases réunis dans un menu.
    await bouton("Plus d’options").click();
    const options = page.getByRole("group", { name: "Plus d’options" });
    await options.waitFor();
    mesures.options =
      (await options.getByRole("button").count()) +
      (await options.getByRole("checkbox").count());
    await page.keyboard.press("Escape");

    // La flèche d’« Envoyer » propose d’envoyer plus tard.
    await bouton("Options d’envoi").click();
    await bouton("Plus tard, à une heure programmée…").click();
    const programmation = page.getByRole("dialog", { name: "Programmer l’envoi" });
    await programmation.waitFor();
    mesures.programmations = await programmation.count();
    await page.keyboard.press("Escape");
    await programmation.waitFor({ state: "detached" });

    // « Cc/Cci » ouvre les copies et donne le focus à Cc.
    const avant = await page.getByLabel("Cci", { exact: true }).count();
    await bouton("Cc/Cci").click();
    const cc = page.getByLabel("Cc", { exact: true });
    await cc.waitFor();
    const focus = await cc.evaluate((champ) => champ === document.activeElement);
    mesures.copies = Number(avant === 0 && focus);

    // « A » montre la mise en forme, cachée d’abord.
    const outils = page.getByRole("toolbar", { name: "Mise en forme" });
    const cachee = !(await outils.isVisible());
    await bouton("Mise en forme").click();
    await outils.waitFor();
    mesures.mises = Number(cachee);
    await page.close();
  }
  console.log(JSON.stringify(mesures));
} finally {
  await navigateur.close();
}
