// Sonde d’acceptation de la carte « Régler les préférences de lecture et d’envoi » : la
// densité et la largeur de lecture restent sur l’appareil de confiance qui les a choisies,
// même après une déconnexion. La langue et la signature suivent la boîte sur un autre
// appareil, qui garde sa propre apparence.
import { ouvrirNavigateur, passerVisite } from "./navigateur.mjs";
import { banc } from "./redaction-commune.mjs";

const base = process.argv[2];
const boite = banc("boite");
const SIGNATURE = "Atelier de recette";

/** Connexion depuis l’accueil, dans la langue que l’appareil a retenue. */
async function entrer(page, confiance = false) {
  await page.goto(new URL("/reception", base).href);
  await page.getByLabel(/^(Adresse de messagerie|Email address)$/).fill(boite);
  await page.getByLabel(/^(Secret de messagerie|Email password)$/).fill(boite);
  // Seul un appareil de confiance garde son apparence et sa langue après la déconnexion.
  if (confiance) await page.getByLabel(/^(Appareil de confiance|Trusted device)$/).check();
  await page.getByRole("button", { name: /^(Se connecter|Sign in)$/ }).click();
  await passerVisite(page);
  await page.getByRole("heading", { name: /^(Réception|Inbox)$/ }).waitFor();
  // Les préférences de la boîte s’appliquent dès leur lecture.
  await page.waitForFunction(() => document.documentElement.dataset.densite);
}

/** Ouvre les Réglages depuis le menu de la boîte, dans la langue affichée. */
async function reglages(page) {
  await page.locator('header a[href="/compte"]').filter({ hasText: boite }).click();
  await page.getByRole("link", { name: /^(Réglages|Settings)$/ }).click();
  await page.getByRole("heading", { name: /^(Réglages|Settings)$/, level: 1 }).waitFor();
}

/** Apparence posée sur la page, et les mesures qu’elle donne. */
const apparence = (page) =>
  page.evaluate(() => {
    const racine = document.documentElement;
    const style = getComputedStyle(racine);
    return [
      racine.dataset.densite,
      racine.dataset.lecture,
      style.getPropertyValue("--hauteur-ligne").trim(),
      style.getPropertyValue("--largeur-lecture").trim(),
    ].join(" ");
  });

const navigateur = await ouvrirNavigateur();
try {
  const premier = await navigateur.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await premier.newPage();
  page.setDefaultTimeout(15000);
  await entrer(page, true);
  await reglages(page);
  // La signature d’abord, puis les préférences : la langue change l’écran en dernier.
  await page.getByRole("textbox", { name: "Signature", exact: true }).click();
  await page.keyboard.type(SIGNATURE);
  await page.getByRole("button", { name: "Enregistrer les réglages" }).click();
  await page.getByText("Réglages enregistrés.", { exact: true }).waitFor();
  await page.getByLabel("Densité des listes", { exact: true }).selectOption("compacte");
  await page.getByLabel("Largeur de lecture", { exact: true }).selectOption("large");
  await page.getByLabel("Langue", { exact: true }).selectOption("en");
  await page.getByRole("button", { name: "Enregistrer les préférences" }).click();
  await page.getByText("Preferences saved.", { exact: true }).waitFor();

  // Déconnecté puis reconnecté, le même appareil de confiance retrouve sa densité et sa largeur.
  await page.locator('header a[href="/compte"]').filter({ hasText: boite }).click();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await page.getByLabel("Email address", { exact: true }).waitFor();
  await entrer(page, true);
  const garde = Number((await apparence(page)) === "compacte large 3rem 84rem");

  // Un autre appareil prend la langue et la signature de la boîte, pas son apparence.
  const second = await navigateur.newContext({ viewport: { width: 1280, height: 900 } });
  const autre = await second.newPage();
  autre.setDefaultTimeout(15000);
  await entrer(autre);
  await autre.waitForFunction(() => document.documentElement.lang === "en");
  const anglais = Number(
    await autre.getByRole("heading", { name: "Inbox", exact: true }).isVisible(),
  );
  const propres = Number((await apparence(autre)) === "confortable normale 4.75rem 72rem");
  await reglages(autre);
  const signature = Number(
    (
      await autre.getByRole("textbox", { name: "Signature", exact: true }).innerText()
    ).includes(SIGNATURE),
  );
  console.log(JSON.stringify({ garde, anglais, propres, signature }));
} finally {
  await navigateur.close();
}
