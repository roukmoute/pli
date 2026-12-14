import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
function banc(...args) {
  const script = fileURLToPath(new URL("./corbeille.py", import.meta.url));
  return execFileSync("python3", ["-B", script, ...args], {
    encoding: "utf8",
  }).trim();
}
// Une conversation de trois lettres. La réponse du milieu part seule.
const adresse = banc("--preparer-fil");
const premier = "Premier courrier";
const milieu = "Courrier du milieu";
const dernier = "Dernier courrier";
const ordre = (objets) => [...objets].sort();

// Relit la boîte jusqu’à l’état attendu, sans passer par le webmail.
async function boite(attendue) {
  const limite = Date.now() + 8000;
  let lue = JSON.parse(banc(adresse));
  while (!isDeepStrictEqual(lue, attendue) && Date.now() < limite) {
    await pause(100);
    lue = JSON.parse(banc(adresse));
  }
  assert.deepEqual(lue, attendue);
  return lue;
}

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({
    viewport: { width: 1280, height: 900 },
  });
  page.setDefaultTimeout(9000);
  await boite({ reception: ordre([premier, milieu, dernier]), corbeille: [] });
  await connecter(page, base, adresse, adresse);
  const lettres = page.getByRole("article");
  const menu = (objet) =>
    page.getByLabel(`Plus · Actions pour ce message · ${objet}`, { exact: true });
  const supprimer = page.getByRole("button", {
    name: "Supprimer ce message",
    exact: true,
  });
  async function deplier(objet) {
    await menu(objet).click();
    await supprimer.waitFor();
  }
  async function ouvrirFil(objet) {
    await page.locator("main [data-fil]", { hasText: objet }).click();
    await menu(objet).waitFor();
  }
  // Attend que la messagerie ait confirmé l’opération lancée par ce clic.
  async function appliquer(bouton) {
    const demande = page.waitForResponse(
      (r) =>
        r.request().method() === "POST" &&
        new URL(r.url()).pathname === "/api/v1/operations",
    );
    await bouton.click();
    const operation = await (await demande).json();
    await page.waitForFunction(async (id) => {
      const reponse = await fetch(`/api/v1/operations/${id}`);
      return (await reponse.json()).etat === "confirmee";
    }, operation.id);
  }

  await ouvrirFil(dernier);
  await menu(premier).waitFor();
  // Un premier essai reçoit un refus simulé : la lettre revient dans le fil.
  await page.route(
    "**/api/v1/operations",
    (route) => {
      const demande = route.request().postDataJSON();
      return route.fulfill({
        json: {
          id: demande.id,
          type: demande.type,
          etat: "refusee",
          revision: 0,
          resultats: demande.cibles.map((id) => ({ id, etat: "refuse" })),
        },
      });
    },
    { times: 1 },
  );
  await deplier(milieu);
  await supprimer.click();
  const annonce = page
    .getByRole("alert")
    .filter({ hasText: "n’a pas pu mettre ce message dans la Corbeille" });
  await annonce.waitFor();
  await menu(milieu).waitFor();
  const refus = await annonce.count();
  const rendues = await lettres.count();
  await page.unrouteAll({ behavior: "wait" });

  // Le nouvel essai part pour de bon. Après rechargement, le fil garde les deux autres.
  await deplier(milieu);
  if (process.env.PLI_CAPTURE_SUPPRESSION) {
    // La capture attend que chaque lettre ait reçu son contenu.
    await page
      .getByText("Chargement du message…")
      .waitFor({ state: "detached" });
    await page.screenshot({ path: process.env.PLI_CAPTURE_SUPPRESSION });
  }
  await appliquer(supprimer);
  await menu(milieu).waitFor({ state: "detached" });
  assert.equal(await annonce.count(), 0);
  await page.reload();
  await menu(premier).waitFor();
  await menu(dernier).waitFor();
  assert.equal(await menu(milieu).count(), 0);
  const gardes = await lettres.count();
  const jetee = await boite({
    reception: ordre([premier, dernier]),
    corbeille: [milieu],
  });

  // Dans la Corbeille, le fil ne montre que la lettre jetée, et la restaure.
  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("link", { name: "Corbeille", exact: true })
    .click();
  await ouvrirFil(milieu);
  const enCorbeille = await lettres.count();
  await appliquer(
    page.getByRole("button", { name: "Restaurer le message", exact: true }),
  );
  const rendue = await boite({
    reception: ordre([premier, milieu, dernier]),
    corbeille: [],
  });
  console.log(
    JSON.stringify({
      rendues,
      refus,
      gardes,
      jetes: jetee.corbeille.length,
      en_corbeille: enCorbeille,
      restaures: rendue.reception.length,
    }),
  );
} finally {
  await navigateur.close();
}
