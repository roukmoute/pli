// Sonde d’acceptation de la carte « Lire le Flux comme un fil d’actualité, comme HEY ». La
// première visite présente le Flux en trois cartes. Les lettres s’y lisent dépliées, sans
// lu ni non-lu, images distantes bloquées, et « Voir plus… » agrandit une lettre longue.
// Après une nouvelle lettre, la visite suivante la coiffe de « Nouveau depuis votre
// dernière visite ». Le menu d’une carte la met de côté, la supprime ou envoie ailleurs
// les prochaines lettres de l’expéditeur ; F la transfère. Rien n’est marqué lu.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { banc, INFOLETTRE, outils } from "./classement-commun.mjs";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const image = readFileSync(new URL("./fixtures/timbre.png", import.meta.url));
let distantes = 0;
const temoin = createServer((_req, res) => {
  distantes++;
  res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" });
  res.end(image);
});
await new Promise((resolve) => temoin.listen(0, "127.0.0.1", resolve));
temoin.unref();
const livrer = (adresse, objet) =>
  execFileSync(
    "python3",
    [
      "-B",
      fileURLToPath(new URL("./flux-feed.py", import.meta.url)),
      "lettre",
      adresse,
      objet,
      String(temoin.address().port),
    ],
    { encoding: "utf8" },
  );
const adresse = banc("--preparer");
// La boîte a sa corbeille, où « Supprimer cette lettre » envoie la lettre.
execFileSync("python3", ["-B", fileURLToPath(new URL("./flux-feed.py", import.meta.url)), "corbeille", adresse]);
const boite = () => JSON.parse(banc(adresse));

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(15000);
  await connecter(page, base, adresse, adresse);
  const { accepter, attendre, ouvrir, servis } = outils(page, base);
  livrer(adresse, "Lettre d’avril");
  livrer(adresse, "Lettre de mai");
  await accepter(INFOLETTRE, "flux");
  await attendre(
    async () => (await servis("flux")).length === 2,
    "Les deux lettres n’arrivent pas au Flux.",
  );
  const luesAvant = boite().lues.length;

  // Première visite : la présentation, en trois cartes.
  await ouvrir("Flux");
  let presentations = 0;
  for (const titre of ["Découvrons le Flux", "Lisez, et laissez couler…", "C’est libérateur !"]) {
    await page.getByRole("heading", { name: titre, level: 2 }).waitFor();
    presentations++;
    const suite = presentations < 3 ? "Suivant" : "Compris";
    await page.getByRole("button", { name: suite, exact: true }).click();
  }
  await page.getByRole("heading", { name: "C’est libérateur !" }).waitFor({ state: "detached" });

  const carte = (objet) => page.getByRole("article", { name: objet, exact: true });
  // Le clavier active un bouton sans dépendre de sa place à l’écran.
  const activer = async (bouton) => {
    await bouton.focus();
    await page.keyboard.press("Enter");
  };
  const titre = 'iframe[title="Contenu du message"]';
  for (const objet of ["Lettre d’avril", "Lettre de mai"])
    await carte(objet).frameLocator(titre).locator(".une").waitFor();
  const depliees = await page.locator(`main article ${titre}`).count();
  const etats = await page.locator("main article").getByText(/^(Non lu|Lu)$/).count();
  const cadre = carte("Lettre de mai").locator(titre);
  const avant = (await cadre.boundingBox()).height;
  await activer(carte("Lettre de mai").getByRole("button", { name: "Voir plus…", exact: true }));
  await page.waitForFunction(
    (hauteur) =>
      [...document.querySelectorAll("[data-deplie] > iframe")].some(
        (cadre) => cadre.getBoundingClientRect().height > hauteur,
      ),
    avant,
  );
  const plus = Number((await cadre.boundingBox()).height > avant);
  const contactees = distantes;

  // Une lettre arrive ; la visite suivante la coiffe de la marque des nouveautés.
  await page.waitForTimeout(1500);
  livrer(adresse, "Lettre de juin");
  await attendre(
    async () => (await servis("flux")).length === 3,
    "La lettre de juin n’arrive pas au Flux.",
  );
  await page.reload();
  const marque = page.getByText("Nouveau depuis votre dernière visite", { exact: true });
  await marque.waitFor();
  const marques = await marque.count();
  const nouvelles = await page.evaluate(() => {
    const elements = Array.from(document.querySelectorAll("main ul[aria-label] > li"));
    const debut = elements.findIndex((li) => li.textContent === "Nouveau depuis votre dernière visite");
    const fin = elements.findIndex((li, rang) => rang > debut && li.getAttribute("aria-hidden") === "true");
    return elements.slice(debut + 1, fin).filter((li) => li.dataset.carte).length;
  });
  await page.setViewportSize({ width: 390, height: 844 });
  const debordements = Number(
    await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
  );
  await page.setViewportSize({ width: 1280, height: 900 });

  // Les gestes passent par le menu de la carte, ouvert et parcouru au clavier.
  const gestes = async (objet) => {
    await activer(carte(objet).getByRole("button", { name: "Gestes de la lettre" }));
    const menu = carte(objet).getByRole("group", { name: "Gestes de la lettre" });
    await menu.waitFor();
    return menu;
  };
  const operation = (type) =>
    page.waitForResponse(
      (r) =>
        r.url().endsWith("/api/v1/operations") &&
        r.request().method() === "POST" &&
        r.request().postDataJSON().type === type,
    );
  let reponse = operation("marquer_pile");
  await activer((await gestes("Lettre d’avril")).getByRole("button", { name: "Mettre de côté" }));
  const cote = Number((await reponse).ok());
  reponse = operation("corbeille");
  await activer((await gestes("Lettre d’avril")).getByRole("button", { name: "Supprimer cette lettre" }));
  await carte("Lettre d’avril").waitFor({ state: "detached" });
  const supprimees = Number((await reponse).ok());
  const lues = boite().lues.length - luesAvant;

  // F transfère la lettre dont la carte a le focus.
  await carte("Lettre de juin").getByRole("button", { name: /Lettre de juin/ }).focus();
  await page.keyboard.press("f");
  await page.waitForURL((url) => url.pathname.startsWith("/ecrire/"));
  const transferts = 1;
  await page.goBack();
  await carte("Lettre de mai").waitFor();

  // La destination de l’expéditeur vaut pour ses lettres présentes et à venir.
  await activer(
    (await gestes("Lettre de mai")).getByRole("button", { name: "Les ranger dans les Justificatifs" }),
  );
  const regle = page.getByText(
    `Les prochains messages de ${INFOLETTRE} iront dans les Justificatifs.`,
  );
  await regle.waitFor();
  const prochaines = await regle.count();
  console.log(
    JSON.stringify({
      presentations,
      depliees,
      etats,
      distantes: contactees,
      plus,
      marques,
      nouvelles,
      cote,
      supprimees,
      transferts,
      prochaines,
      debordements,
      lues,
    }),
  );
} finally {
  await navigateur.close();
}
