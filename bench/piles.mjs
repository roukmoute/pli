import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const [base, mode, connue] = process.argv.slice(2);
const fixture = fileURLToPath(new URL("./piles.py", import.meta.url));
const banc = (arg) =>
  execFileSync("python3", ["-B", fixture, arg], { encoding: "utf8" }).trim();
const boite = Number(mode === "--reprendre" ? connue : banc("--preparer"));
const adresse = `piles-${boite}@recette.test`;
const navigateur = await ouvrirNavigateur();

function compte(page, nom, nombre) {
  if (nom === "Répondre plus tard")
    return page.getByRole("button", { name: nom + " " + nombre, exact: true });
  return page
    .locator("details > summary")
    .filter({ hasText: new RegExp(`^${nom}\\s+${nombre}$`) });
}
async function voirPile(page, nom) {
  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("link", { name: nom, exact: true })
    .click();
  await page
    .getByRole("heading", { name: nom, exact: true, level: 1 })
    .waitFor();
}
async function ouvrir(page, objet) {
  await page.getByRole("button", { name: new RegExp(objet) }).click();
  await page
    .getByRole("heading", { name: objet, exact: true, level: 1 })
    .waitFor();
}
async function marquer(page, objet, nom, touche) {
  await ouvrir(page, objet);
  const confirme = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      new URL(r.url()).pathname === "/api/v1/operations",
  );
  if (touche) await page.keyboard.press(touche);
  else await page.getByRole("button", { name: nom, exact: true }).click();
  assert.equal((await confirme).status(), 200);
  await page
    .getByRole("button", { name: nom, exact: true, pressed: true })
    .waitFor();
  await page.getByRole("button", { name: /Retour/ }).click();
  await page.getByRole("heading", { name: "Réception", exact: true }).waitFor();
}

try {
  const contexte = await navigateur.newContext();
  const page = await contexte.newPage();
  page.setDefaultTimeout(12000);
  await connecter(page, base, adresse, adresse);
  const tard = "Répondre plus tard",
    cote = "De côté";
  if (mode === "--reprendre") {
    await compte(page, tard, 1).waitFor();
    await compte(page, cote, 1).waitFor();
    const objets = [];
    for (const [pile, attendu] of [
      [tard, "Lettre B"],
      [cote, "Lettre C"],
    ]) {
      await voirPile(page, pile);
      await page.getByRole("button", { name: new RegExp(attendu) }).waitFor();
      objets.push(
        ...(await page
          .locator("main [data-fil] [id^='objet-']")
          .allTextContents()),
      );
    }
    assert.deepEqual(objets.sort(), ["Lettre B", "Lettre C"]);
    process.stdout.write(JSON.stringify({ conserves: objets.length }));
  } else {
    const avant = JSON.parse(banc(adresse));
    assert.equal(avant.length, 3);
    assert.equal(avant.filter(([, , etoile]) => etoile).length, 1);
    await compte(page, cote, 0).waitFor();
    assert.equal(
      await page.getByRole("complementary", { name: tard }).count(),
      0,
    );
    await marquer(page, "Lettre A", tard, "l");
    await marquer(page, "Lettre B", tard);
    await marquer(page, "Lettre C", "Mettre de côté", "a");
    const deux = compte(page, tard, 2);
    const un = compte(page, cote, 1);
    await deux.waitFor();
    await un.waitFor();
    const fils = page
      .locator("main [data-fil]")
      .filter({ hasText: /Lettre [AB]/ });
    const doublons = await fils.count();
    assert.equal(await deux.getAttribute("aria-expanded"), "false");
    const plus_tard = Number(
      (await deux.getAttribute("aria-label")).split(" ").at(-1),
    );
    const de_cote = Number(await un.locator("strong").textContent());
    await deux.focus();
    await deux.press("Enter");
    const lien = page.getByRole("link", { name: "Lettre B", exact: true });
    await lien.focus();
    await lien.press("Enter");
    const titre = page.getByRole("heading", {
      name: "Lettre B",
      exact: true,
      level: 1,
    });
    await titre.waitFor();
    const ouverts = await titre.count();
    await page.getByRole("button", { name: /Retour/ }).click();
    await deux.waitFor();
    let navigations = 0;
    page.on("request", (req) => {
      if (req.isNavigationRequest() && req.frame() === page.mainFrame())
        navigations++;
    });
    const autre = await contexte.newPage();
    await autre.goto(new URL("/reception", base).href, {
      waitUntil: "domcontentloaded",
    });
    await voirPile(autre, tard);
    await ouvrir(autre, "Lettre A");
    await autre
      .getByRole("button", { name: tard, pressed: true, exact: true })
      .click();
    const restant = compte(page, tard, 1);
    await restant.waitFor();
    assert.equal(navigations, 0);
    await fils.filter({ hasText: "Lettre A" }).waitFor();
    const revenus = await fils.count();
    const restants = Number(
      (await restant.getAttribute("aria-label")).split(" ").at(-1),
    );
    const apres = JSON.parse(banc(adresse));
    assert.deepEqual(apres, avant);
    process.stdout.write(
      JSON.stringify({
        boite,
        plus_tard,
        doublons,
        revenus,
        de_cote,
        ouverts,
        restants,
        intacts: apres.length,
      }),
    );
  }
} finally {
  await navigateur.close();
}
