// Sonde d’acceptation de la carte « Lire et répondre sur téléphone » : le parcours au
// doigt sur 390 × 844, puis chaque écran aux trois formats et à 200 %.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";
import {
  debordements,
  FORMATS,
  fenetre,
  parcourirAuDoigt,
  petitesCibles,
} from "./mobile.mjs";

const base = process.argv[2];
// Identifiants fictifs de la boîte de recette.
const alice = "alice@recette.test";
const secret = "alice-test";

// Boîte jetable dont une lettre vient d’une adresse très longue, sans espace, avec un PDF :
// arrivée avant le premier rattachement, elle est en Réception.
const banc = (...args) =>
  execFileSync("python3", ["-B", fileURLToPath(new URL("./galerie.py", import.meta.url)), ...args], {
    encoding: "utf8",
  }).trim();
const longue = banc("boite");
banc("attente", longue);

const navigateur = await ouvrirNavigateur();
try {
  async function ouvrir(format, zoom) {
    const contexte = await navigateur.newContext(fenetre(format, zoom));
    const page = await contexte.newPage();
    page.setDefaultTimeout(12000);
    await connecter(page, base, alice, secret, true);
    await page.locator("[data-fil]").nth(2).waitFor();
    return { contexte, page };
  }

  const telephone = await ouvrir(FORMATS[0], 1);
  const mesures = await parcourirAuDoigt(telephone.page);
  await telephone.contexte.close();

  // Chaque écran, à chaque format et à 200 % : rien ne déborde, et au doigt
  // chaque commande offre 44 px.
  const debords = [];
  const petites = [];
  for (const format of FORMATS) {
    for (const zoom of [1, 2]) {
      const { contexte, page } = await ouvrir(format, zoom);
      const relever = async (ecran) => {
        await page.waitForTimeout(200);
        for (const d of await debordements(page))
          debords.push(`${format.width}×${format.height} ${zoom * 100} % ${ecran} : ${d}`);
        if (format.tactile && zoom === 1)
          for (const c of await petitesCibles(page))
            petites.push(`${format.width}×${format.height} ${ecran} : ${c}`);
      };
      await relever("réception");
      await page.getByRole("button", { name: "Menu", exact: true }).click();
      await page.getByRole("dialog", { name: "Menu" }).waitFor();
      await relever("menu");
      await page.keyboard.press("Escape");
      await page.locator("[data-fil]").first().click();
      await page.getByRole("button", { name: /Retour/ }).waitFor();
      const lien = await page.locator("main a[href*='/message/']").first().getAttribute("href");
      await relever("fil");
      await page.getByRole("button", { name: "Répondre", exact: true }).first().click();
      await page.locator("[data-reponse]").waitFor();
      await relever("réponse");
      const [, fil, message] = lien.match(/\/fil\/([^/]+)\/message\/([^/?#]+)/);
      await page.goto(new URL(`/message/${fil}/${message}`, base).href);
      await page.getByRole("heading", { level: 1 }).first().waitFor();
      await relever("lettre seule");
      await page.goto(new URL("/ecrire", base).href);
      const a = page.getByLabel("À", { exact: true });
      await a.fill("une.adresse-particulierement-longue@exemple.test");
      await a.press("Enter");
      await page.getByRole("button", { name: /^Corriger une\.adresse/ }).waitFor();
      await relever("rédaction");
      for (const [ecran, chemin] of [
        ["nouveaux expéditeurs", "/nouveaux-expediteurs"],
        ["envois", "/envois"],
        ["recherche", "/recherche?requete=bulletin&perimetre=reception"],
      ]) {
        await page.goto(new URL(chemin, base).href);
        await page.getByRole("heading", { level: 1 }).first().waitFor();
        await relever(ecran);
      }
      await contexte.close();
    }
  }
  // Une adresse sans espace se replie dans le fil comme sur la page de la lettre seule.
  for (const zoom of [1, 2]) {
    const contexte = await navigateur.newContext(fenetre(FORMATS[0], zoom));
    const page = await contexte.newPage();
    page.setDefaultTimeout(12000);
    await connecter(page, base, longue, longue, true);
    await page.locator("[data-fil]", { hasText: "Devis en attente" }).click();
    await page.getByRole("heading", { name: "Devis en attente", level: 1 }).waitFor();
    const lien = await page.locator("main a[href*='/message/']").first().getAttribute("href");
    for (const [ecran, ouvrirEcran] of [
      ["fil d’une adresse longue", async () => undefined],
      ["lettre seule d’une adresse longue", async () => {
        const [, fil, message] = lien.match(/\/fil\/([^/]+)\/message\/([^/?#]+)/);
        await page.goto(new URL(`/message/${fil}/${message}`, base).href);
        await page.getByRole("heading", { name: "Devis en attente", level: 1 }).waitFor();
      }],
    ]) {
      await ouvrirEcran();
      await page.waitForTimeout(200);
      for (const d of await debordements(page))
        debords.push(`390×844 ${zoom * 100} % ${ecran} : ${d}`);
      if (zoom === 1)
        for (const c of await petitesCibles(page)) petites.push(`390×844 ${ecran} : ${c}`);
    }
    await contexte.close();
  }
  for (const ligne of [...debords, ...petites]) console.error(ligne);
  console.log(
    JSON.stringify({
      ...mesures,
      debordements: debords.length,
      petites: petites.length,
    }),
  );
} finally {
  await navigateur.close();
}
