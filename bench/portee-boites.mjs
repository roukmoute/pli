// Sonde d’acceptation de la carte « Garder la même boîte d’une liste à l’autre » : une boîte
// choisie dans la Réception réunie vaut ensuite pour « Réception » du menu et pour le Flux ;
// « Revenir à toutes les boîtes » rend la Réception réunie, explicitement. En « Toutes les
// boîtes », le Flux et les Justificatifs réunissent les lettres de chaque boîte, chacune avec
// l’étiquette de la sienne.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { avatarBoites, connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const sonde = fileURLToPath(new URL("./reception-unifiee.py", import.meta.url));
const banc = (...args) =>
  JSON.parse(execFileSync("python3", ["-B", sonde, ...args], { encoding: "utf8" }));
const [alice, bob] = banc("preparer");
banc("listes", alice, bob);
const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(15000);
  const api = (chemin) => new URL("/api/v1" + chemin, base).href;
  const ligne = (objet) => page.locator("main [data-fil]", { hasText: objet });
  const enTete = (texte) => avatarBoites(page, texte);
  const menu = async (lien) => {
    await page.getByRole("button", { name: "Menu", exact: true }).click();
    await page.getByRole("dialog").getByRole("link", { name: lien, exact: true }).click();
    await page.getByRole("heading", { name: lien, exact: true, level: 1 }).waitFor();
  };
  await connecter(page, base, alice, alice);
  await ligne("Dossier bleu").waitFor();
  const a = (await (await page.request.get(api("/session"))).json()).account_id;
  const rattachement = await page.request.post(api("/accounts"), {
    data: { address: bob, password: bob },
  });
  assert.equal(rattachement.status(), 200);
  const b = (await (await page.request.get(api("/accounts"))).json()).boites.find(
    (boite) => boite.adresse === bob,
  ).id;
  // Dans chaque boîte, l’infolettre va au Flux et le reçu aux Justificatifs.
  async function classer(compte, objet, vers) {
    const headers = { "X-Pli-Compte": String(compte) };
    let fil;
    for (let essai = 0; !fil && essai < 200; essai++) {
      const liste = await (await page.request.get(api("/views/reception"), { headers })).json();
      fil = [...(liste.nouveaux ?? []), ...(liste.deja_vus ?? [])].find((f) => f.objet === objet);
      if (!fil) await page.waitForTimeout(100);
    }
    assert.ok(fil, `${objet} n’est pas encore relevé.`);
    const reponse = await page.request.post(api("/operations"), {
      headers,
      data: { id: randomUUID(), type: "changer_destination", vue: "reception", cibles: [fil.id], vers },
    });
    assert.ok(reponse.ok(), `${objet} : ${reponse.status()}`);
  }
  for (const [compte, lieu] of [[a, "du nord"], [b, "du sud"]]) {
    await classer(compte, `Nouvelles ${lieu}`, "flux");
    await classer(compte, `Reçu ${lieu}`, "justificatifs");
  }
  await page.goto(new URL("/reception?boite=" + a, base).href);
  await enTete("Toutes les boîtes").waitFor();
  await ligne("Dossier vert").waitFor();

  // Choisir la boîte de Bob dans la Réception réunie.
  await page.locator("main summary", { hasText: "boîtes réunies" }).click();
  await page
    .getByRole("list", { name: "Boîtes réunies dans Réception" })
    .getByRole("button", { name: new RegExp(bob) })
    .click();
  await enTete(bob).waitFor();
  await ligne("Dossier vert").waitFor();

  // « Réception », dans le menu, garde la boîte de Bob ; le Flux aussi.
  await menu("Réception");
  await ligne("Dossier vert").waitFor();
  const gardees = Number(
    (await ligne("Dossier bleu").count()) === 0 && (await enTete(bob).count()) === 1,
  );
  await menu("Flux");
  const flux = await enTete(bob).count();

  // Le retour à toutes les boîtes se fait explicitement.
  await menu("Réception");
  await page.getByRole("button", { name: "Revenir à toutes les boîtes", exact: true }).click();
  await enTete("Toutes les boîtes").waitFor();
  await ligne("Dossier bleu").waitFor();
  const toutes = Number((await ligne("Dossier vert").count()) === 1);

  // Le Flux et les Justificatifs réunissent les deux boîtes, chaque lettre étiquetée.
  const etiquettes = async () =>
    new Set(
      await page
        .locator("main [data-fil] small[title]")
        .evaluateAll((s) => s.map((e) => e.getAttribute("title"))),
    );
  await menu("Flux");
  await enTete("Toutes les boîtes").waitFor();
  await ligne("Nouvelles du nord").waitFor();
  await ligne("Nouvelles du sud").waitFor();
  const boites_flux = (await etiquettes()).size;
  await menu("Justificatifs");
  await enTete("Toutes les boîtes").waitFor();
  await ligne("Reçu du nord").waitFor();
  await ligne("Reçu du sud").waitFor();
  const boites_justificatifs = (await etiquettes()).size;
  // Le menu de l’avatar filtre la liste ouverte, y compris vers une autre boîte.
  const panneau = page.getByRole("navigation", { name: "Afficher le courrier de…" });
  const choix = (nom) => panneau.getByRole("button", { name: nom, exact: true });
  const ouvrir = async (nom) => {
    await enTete(nom).click();
    await choix(nom).waitFor();
    assert.equal(await choix(nom).getAttribute("aria-current"), "true");
    assert.equal(await panneau.locator('[aria-current="true"]').count(), 1);
  };
  await ouvrir("Toutes les boîtes");
  await choix(alice).waitFor();
  await choix(bob).waitFor();
  const adresses = await panneau.getByRole("button", { name: /@/ }).count();
  await choix(alice).click();
  await enTete(alice).waitFor();
  await ligne("Reçu du nord").waitFor();
  const filtres = Number((await ligne("Reçu du sud").count()) === 0);
  await ouvrir(alice);
  await choix("Toutes les boîtes").click();
  await enTete("Toutes les boîtes").waitFor();
  await ligne("Reçu du sud").waitFor();
  const reunies = (await etiquettes()).size;
  console.log(
    JSON.stringify({ gardees, flux, toutes, boites_flux, boites_justificatifs, adresses, filtres, reunies }),
  );
} finally {
  await navigateur.close();
}
