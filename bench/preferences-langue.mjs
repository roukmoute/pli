// Sonde d’acceptation de la carte « Régler les préférences de lecture et d’envoi » : une fois
// l’anglais choisi, aucun libellé que le dictionnaire écrit en français ne reste à l’écran,
// ni sur la page de connexion, qui retient ce choix, ni dans le courrier.
import { en } from "../web/src/i18n/en.ts";
import { fr } from "../web/src/i18n/fr.ts";
import { ouvrirNavigateur, passerVisite } from "./navigateur.mjs";
import { banc } from "./redaction-commune.mjs";

const base = process.argv[2];
const boite = banc("boite");
// Libellés propres au français : ceux qu’aucune clé n’écrit ainsi en anglais.
const ANGLAIS = new Set(Object.values(en));
const FRANCAIS = [...new Set(Object.values(fr))].filter((l) => !ANGLAIS.has(l));

/** Libellés français du dictionnaire présents dans la page : textes et noms accessibles. */
const restants = (page) =>
  page.evaluate((libelles) => {
    const cherches = new Set(libelles);
    const vus = new Set();
    const relever = (texte) => {
      const propre = texte?.trim();
      if (propre && cherches.has(propre)) vus.add(propre);
    };
    for (const element of document.body.querySelectorAll("*")) {
      if (element.closest("script, style, template")) continue;
      for (const attribut of ["aria-label", "title", "placeholder", "alt"]) {
        relever(element.getAttribute(attribut));
      }
      const textes = [...element.childNodes].filter(
        (noeud) => noeud.nodeType === Node.TEXT_NODE,
      );
      for (const texte of textes) relever(texte.textContent);
      relever(textes.map((texte) => texte.textContent).join(""));
    }
    return [...vus];
  }, FRANCAIS);

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(15000);
  const vus = [];
  // En français, la page de connexion montre bien des libellés du dictionnaire.
  await page.goto(new URL("/reception", base).href);
  await page.getByLabel("Adresse de messagerie", { exact: true }).waitFor();
  const detectes = Number((await restants(page)).length > 0);

  // Le libellé de connexion entoure la liste : son texte compte aussi les langues proposées.
  await page
    .getByRole("combobox", { name: "Langue", exact: true })
    .selectOption("en");
  await page.getByLabel("Email address", { exact: true }).waitFor();
  const connexion = await restants(page);
  vus.push(...connexion);
  // La visite suivante s’ouvre en anglais sur le même appareil.
  await page.reload();
  await page.getByLabel(/^(Adresse de messagerie|Email address)$/).waitFor();
  const retenue = Number(
    (await page.getByLabel("Email address", { exact: true }).isVisible()) &&
      (await page.evaluate(() => document.documentElement.lang)) === "en",
  );

  // Dans le courrier, la langue de la boîte s’applique : elle choisit l’anglais.
  await page.getByLabel("Email address", { exact: true }).fill(boite);
  await page.getByLabel("Email password", { exact: true }).fill(boite);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await passerVisite(page);
  await page.getByRole("heading", { name: /^(Réception|Inbox)$/ }).waitFor();
  await page.waitForFunction(() => document.documentElement.dataset.densite);
  await page.locator('header a[href="/compte"]').filter({ hasText: boite }).click();
  await page.getByRole("link", { name: /^(Réglages|Settings)$/ }).click();
  await page.getByLabel("Langue", { exact: true }).selectOption("en");
  await page.getByRole("button", { name: "Enregistrer les préférences" }).click();
  await page.getByText("Preferences saved.", { exact: true }).waitFor();
  vus.push(...(await restants(page)));
  // La réception, le menu et la rédaction.
  await page.getByRole("button", { name: "Menu", exact: true }).click();
  const menu = page.getByRole("dialog");
  await menu.getByRole("link", { name: "Inbox", exact: true }).waitFor();
  vus.push(...(await restants(page)));
  await menu.getByRole("link", { name: "Inbox", exact: true }).click();
  await page.getByRole("heading", { name: "Inbox", exact: true }).waitFor();
  vus.push(...(await restants(page)));
  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await page.getByRole("dialog").getByRole("link", { name: "Write", exact: true }).click();
  await page.getByRole("heading", { name: "Write", level: 1 }).waitFor();
  vus.push(...(await restants(page)));
  const courrier = new Set(vus.slice(connexion.length));
  if (vus.length) console.error(`Libellés restés en français : ${[...new Set(vus)].join(" | ")}`);
  console.log(
    JSON.stringify({
      detectes,
      connexion: connexion.length,
      retenue,
      courrier: courrier.size,
    }),
  );
} finally {
  await navigateur.close();
}
