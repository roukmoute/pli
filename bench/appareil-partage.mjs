// Sur un appareil partagé, la déconnexion propose d’enregistrer la saisie et ne laisse rien.
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";
import { brouillonsDeposes, preparerBoite } from "./stockage.mjs";

const base = process.argv[2];
const adresse = preparerBoite();
const navigateur = await ouvrirNavigateur();
const texte = "Brouillon écrit sur un poste partagé";
try {
  const contexte = await navigateur.newContext();
  contexte.setDefaultTimeout(12000);
  const page = await contexte.newPage();
  await connecter(page, base, adresse, adresse);
  const persistants = (await contexte.cookies()).filter(
    (cookie) => cookie.expires > 0,
  ).length;
  // Une lettre lue, puis un message commencé et jamais enregistré en ligne.
  await page.getByRole("button", { name: /Lettre lourde 1/ }).click();
  await page.getByTitle("Contenu du message").waitFor();
  await page.getByRole("button", { name: /Retour/ }).click();
  await page.getByRole("link", { name: "Écrire", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Objet", exact: true })
    .fill("Poste partagé");
  await page.getByRole("textbox", { name: "Contenu du message" }).fill(texte);
  // Le menu des boîtes se nomme par l’adresse qu’il montre.
  await page.locator('header a[href="/compte"]').filter({ hasText: adresse }).click();
  await page.getByRole("button", { name: "Se déconnecter" }).click();
  const question = page.getByRole("dialog", {
    name: "Un brouillon n’est pas enregistré en ligne",
  });
  await question.waitFor();
  const propositions = await question.count();
  await question
    .getByRole("button", { name: "L’enregistrer en ligne et se déconnecter" })
    .click();
  await page.getByRole("heading", { name: "Connexion" }).waitFor();
  const locales = await page.evaluate(async () => {
    const bases = (await indexedDB.databases()).length;
    const cles = [
      ...Object.keys(localStorage),
      ...Object.keys(sessionStorage),
    ].filter((cle) => cle.startsWith("pli.")).length;
    const copies = "caches" in window ? (await caches.keys()).length : 0;
    return bases + cles + copies;
  });
  const traces = locales + (await contexte.cookies()).length;
  // Le serveur dépose ensuite le brouillon dans le dossier de la messagerie.
  let brouillons = 0;
  const fin = Date.now() + 10000;
  while (!brouillons && Date.now() < fin) {
    brouillons = brouillonsDeposes(adresse).filter(
      (lettre) => lettre.texte.trim() === texte,
    ).length;
    if (!brouillons) await new Promise((suite) => setTimeout(suite, 200));
  }
  console.log(
    JSON.stringify({ persistants, propositions, brouillons, traces }),
  );
} finally {
  await navigateur.close();
}
