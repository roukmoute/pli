// Un budget réduit : les lectures anciennes quittent le cache, le brouillon local reste.
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";
import {
  attendreLignes,
  lignes,
  preparerBoite,
  simulerStockage,
} from "./stockage.mjs";

const base = process.argv[2];
const adresse = preparerBoite();
const navigateur = await ouvrirNavigateur();
const lue = (n) => (l) =>
  l.groupe === "corps" && l.texte.includes(`Lettre lourde ${n}.`);
try {
  const page = await navigateur.newPage();
  page.setDefaultTimeout(12000);
  // Un dixième d’un quota d’un million d’octets : cent mille caractères de copies.
  await page.addInitScript(simulerStockage, { quota: 1_000_000 });
  await connecter(page, base, adresse, adresse, true);
  // Le serveur ne reçoit aucun brouillon : la saisie reste sur l’appareil.
  await page.route("**/api/v1/drafts**", (route) => route.abort());
  async function lire(n) {
    await page
      .getByRole("button", { name: new RegExp(`Lettre lourde ${n}`) })
      .click();
    await attendreLignes(page, (toutes) => toutes.some(lue(n)));
    await page.getByRole("button", { name: /Retour/ }).click();
    await page
      .getByRole("heading", { name: "Réception", exact: true })
      .waitFor();
  }
  await lire(1);
  await lire(2);
  await page.getByRole("link", { name: "Écrire", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Objet", exact: true })
    .fill("Note gardée sur l’appareil");
  await page
    .getByRole("textbox", { name: "Contenu du message" })
    .fill("Texte écrit avant les lectures suivantes");
  await attendreLignes(page, (toutes) =>
    toutes.some((l) => l.groupe === "brouillon"),
  );
  await page.goto(new URL("/reception", base).href);
  await page.getByRole("heading", { name: "Réception", exact: true }).waitFor();
  for (const n of [3, 4, 5]) await lire(n);
  const finales = await lignes(page);
  console.log(
    JSON.stringify({
      anciennes: finales.filter((l) => lue(1)(l) || lue(2)(l)).length,
      recentes: finales.filter(lue(5)).length,
      brouillons: finales.filter(
        (l) =>
          l.groupe === "brouillon" &&
          l.texte.includes("Texte écrit avant les lectures suivantes"),
      ).length,
    }),
  );
} finally {
  await navigateur.close();
}
