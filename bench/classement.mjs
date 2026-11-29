import assert from "node:assert/strict";
import { banc, CAISSE, outils } from "./classement-commun.mjs";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const adresse = banc("--preparer");
// Lecture directe de la boîte, sans passer par le webmail.
const boite = () => JSON.parse(banc(adresse));

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({
    viewport: { width: 1280, height: 900 },
  });
  page.setDefaultTimeout(9000);
  await connecter(page, base, adresse, adresse);
  const { accepter, attendre, lire, ouvrir, servis } = outils(page, base);
  // Après le rattachement, la caisse envoie deux reçus : ils iront aux Justificatifs.
  banc("--livrer", "caisse", adresse, "Reçu 1", "Reçu 2");
  await accepter(CAISSE, "justificatifs");
  await attendre(
    async () => (await servis("justificatifs")).length === 2,
    "Les deux reçus ne sont pas arrivés aux Justificatifs.",
  );
  const decision = () =>
    lire(`screener/decisions?adresse=${encodeURIComponent(CAISSE)}`);
  const recus = async (liste) =>
    (await servis(liste)).filter((objet) => objet.startsWith("Reçu")).length;

  await ouvrir("Justificatifs");
  const ligne = (objet) => page.locator("main [data-fil]", { hasText: objet });
  const rangee = (objet) =>
    page.locator("main li", {
      has: page.locator("[data-fil]", { hasText: objet }),
    });
  await ligne("Reçu 2").waitFor();
  const avant = await page.locator("main [data-fil]").count();

  // Un geste classe ce seul reçu en Réception : sa ligne part avant toute réponse.
  let liberer;
  const retenue = new Promise((continuer) => {
    liberer = continuer;
  });
  await page.route("**/api/v1/operations", async (route) => {
    await retenue;
    await route.continue();
  });
  await rangee("Reçu 2")
    .getByRole("button", { name: "Classer en Réception", exact: true })
    .click();
  await ligne("Reçu 2").waitFor({ state: "detached" });
  const immediats = avant - (await page.locator("main [data-fil]").count());
  liberer();
  const annonce = page.getByRole("complementary");
  await annonce.getByText("1 fil classé en Réception.").waitFor();
  await page.unrouteAll({ behavior: "wait" });
  const classes = await recus("reception");

  // Le reçu suivant de la caisse suit toujours sa règle : il arrive aux Justificatifs.
  banc("--livrer", "caisse", adresse, "Reçu 3");
  await attendre(
    async () => (await servis("justificatifs")).includes("Reçu 3"),
    "Le reçu suivant n’est pas arrivé aux Justificatifs.",
  );
  const suivants = (await servis("justificatifs")).filter(
    (objet) => objet === "Reçu 3",
  ).length;
  const enVigueur = await decision();
  assert.equal(enVigueur.destination, "justificatifs");

  // Le choix pour les prochains messages est un geste à part : il modifie la décision.
  const etendre = annonce.getByRole("button", {
    name: `Y classer aussi les prochains messages de ${CAISSE}`,
    exact: true,
  });
  if (process.env.PLI_CAPTURE_CLASSEMENT)
    await page.screenshot({ path: process.env.PLI_CAPTURE_CLASSEMENT });
  await etendre.click();
  await annonce
    .getByText(`Les prochains messages de ${CAISSE} iront en Réception.`)
    .waitFor();
  const modifiee = await decision();
  const regles = Number(
    modifiee.destination === "reception" &&
      modifiee.revision === enVigueur.revision + 1,
  );
  // Les reçus sans destination propre suivent aussitôt la nouvelle règle.
  await attendre(
    async () => (await recus("justificatifs")) === 0,
    "Des reçus sont restés aux Justificatifs.",
  );
  const reception = await recus("reception");
  // La messagerie n’a rien eu à déplacer : toutes les lettres sont dans sa boîte de réception.
  const lettres = boite().reception.length;
  console.log(
    JSON.stringify({
      immediats,
      classes,
      suivants,
      regles,
      reception,
      lettres,
    }),
  );
} finally {
  await navigateur.close();
}
