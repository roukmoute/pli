import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const INFOLETTRE = "lettre@recette.test";
export const CAISSE = "caisse@recette.test";

export function banc(...args) {
  const script = fileURLToPath(new URL("./classement.py", import.meta.url));
  return execFileSync("python3", ["-B", script, ...args], {
    encoding: "utf8",
  }).trim();
}

/** Accès à l’API du webmail avec la session de la page, et gestes communs aux deux parcours. */
export function outils(page, base) {
  const api = (chemin) => new URL(`/api/v1/${chemin}`, base).href;
  async function lire(chemin) {
    const reponse = await page.request.get(api(chemin));
    assert.equal(reponse.status(), 200);
    return reponse.json();
  }
  // Attend que le webmail ait relevé ce que le banc vient de livrer.
  async function attendre(constat, message) {
    for (let essai = 0; essai < 200; essai++) {
      const valeur = await constat();
      if (valeur) return valeur;
      await page.waitForTimeout(100);
    }
    assert.fail(message);
  }
  // Accepte l’expéditeur que le tri vient de recevoir, vers la liste choisie.
  async function accepter(adresse, destination) {
    const entree = await attendre(
      async () =>
        (await lire("screener?details=true")).expediteurs.find(
          (expediteur) => expediteur.adresse === adresse,
        ),
      `Le tri n’a pas reçu ${adresse}.`,
    );
    const reponse = await page.request.post(api("screener/decisions"), {
      data: {
        adresse,
        decision: "accepte",
        destination,
        revision_attendue: entree.revision,
      },
    });
    assert.equal(reponse.status(), 200);
  }
  async function ouvrir(destination) {
    await page.getByRole("button", { name: "Menu", exact: true }).click();
    await page
      .getByRole("dialog")
      .getByRole("link", { name: destination, exact: true })
      .click();
    await page
      .getByRole("heading", { name: destination, exact: true, level: 1 })
      .waitFor();
  }
  // Objet de chaque ligne de la liste affichée, dans l’ordre de l’écran.
  const objets = () =>
    page
      .locator("main [data-fil] [id^='objet-']")
      .evaluateAll((titres) => titres.map((titre) => titre.textContent.trim()));
  // Objets des fils de cette liste, tels que l’API les sert.
  async function servis(liste) {
    const { nouveaux, deja_vus } = await lire(`views/${liste}`);
    return [...nouveaux, ...deja_vus].map((fil) => fil.objet);
  }
  return { lire, attendre, accepter, ouvrir, objets, servis };
}
