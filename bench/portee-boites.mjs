// Sonde d’acceptation de la carte « Garder la même boîte d’une liste à l’autre » : une boîte
// choisie dans la Réception réunie vaut ensuite pour « Réception » du menu et pour le Flux ;
// « Revenir à toutes les boîtes » rend la Réception réunie, explicitement.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const sonde = fileURLToPath(new URL("./reception-unifiee.py", import.meta.url));
const [alice, bob] = JSON.parse(
  execFileSync("python3", ["-B", sonde, "preparer"], { encoding: "utf8" }),
);
const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(15000);
  const api = (chemin) => new URL("/api/v1" + chemin, base).href;
  const ligne = (objet) => page.locator("main [data-fil]", { hasText: objet });
  const enTete = (texte) => page.locator('header a[href="/compte"]').filter({ hasText: texte });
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
  console.log(JSON.stringify({ gardees, flux, toutes }));
} finally {
  await navigateur.close();
}
