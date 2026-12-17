import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const ATELIER = "atelier@recette.test";
const DEMARCHEUR = "demarcheur@recette.test";
function banc(...args) {
  const script = fileURLToPath(new URL("./dossiers.py", import.meta.url));
  return execFileSync("python3", ["-B", script, ...args], {
    encoding: "utf8",
  }).trim();
}
const adresse = banc("--preparer");
// Lecture directe de la boîte, sans passer par le webmail.
const boite = () => JSON.parse(banc(adresse));
const api = (chemin) => new URL(`/api/v1/${chemin}`, base).href;

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({
    viewport: { width: 1280, height: 900 },
  });
  page.setDefaultTimeout(9000);
  await connecter(page, base, adresse, adresse);
  const ligne = (objet) => page.locator("main [data-fil]", { hasText: objet });
  // Le titre de la réception peut être visible pendant l’import du courrier initial.
  await Promise.all(
    ["Fil A", "Fil B", "Fil C"].map((objet) => ligne(objet).waitFor()),
  );
  banc("--livrer", adresse);
  const coche = (objet) =>
    page.getByRole("checkbox", { name: `Sélectionner ${objet}`, exact: true });
  const commande = (nom) => page.getByRole("button", { name: nom, exact: true });
  // La messagerie a confirmé quand plus aucun signe d’attente ni refus ne s’affiche.
  const conclusion = () =>
    page.waitForFunction(
      () =>
        !document.querySelector("[role=alert]") &&
        !document.querySelector("main")?.textContent.includes("en attente"),
    );
  async function lire(chemin) {
    const reponse = await page.request.get(api(chemin));
    assert.equal(reponse.status(), 200);
    return reponse.json();
  }
  // Décisions de tri, prises ou en attente, qui portent sur cette adresse.
  async function decisionsPour(expediteur) {
    const listes = await Promise.all(
      ["screener", "screener/historique"].map((liste) =>
        lire(`${liste}?details=true`),
      ),
    );
    return listes
      .flatMap((liste) => liste.expediteurs)
      .filter((entree) => entree.adresse === expediteur).length;
  }
  async function ouvrir(destination) {
    await commande("Menu").click();
    await page
      .getByRole("dialog")
      .getByRole("link", { name: destination, exact: true })
      .click();
    await page
      .getByRole("heading", { name: destination, exact: true, level: 1 })
      .waitFor();
  }
  const { folders } = await lire("folders");
  const reclames = `folders/${folders.find((d) => d.role === "junk").id}/messages`;
  const totaux = async () => [
    (await lire("views/reception")).total,
    (await lire(reclames)).total,
  ];
  assert.deepEqual(await totaux(), [3, 0]);
  const avant = await decisionsPour(ATELIER);

  // « Plus » déplie la commande, sous son seul libellé : un simple déplacement.
  await coche("Fil B").check();
  await coche("Fil C").check();
  await commande("Plus").click();
  assert.equal(await page.getByText(/Signaler/).count(), 0);
  await commande("Déplacer vers Indésirables").click();
  await ligne("Fil C").waitFor({ state: "detached" });
  await conclusion();
  assert.deepEqual(boite().indesirables, ["Fil B", "Fil C"]);
  const [laisses, indesirables] = await totaux();
  assert.equal(await page.locator("main [data-fil]").count(), laisses);
  const decisions = (await decisionsPour(ATELIER)) - avant;

  // Sortie des Indésirables, une lettre retrouve la boîte de réception.
  await ouvrir("Indésirables");
  await coche("Fil B").check();
  if (process.env.PLI_CAPTURE_INDESIRABLES)
    await page.screenshot({ path: process.env.PLI_CAPTURE_INDESIRABLES });
  await commande("Sortir des Indésirables").click();
  await ligne("Fil B").waitFor({ state: "detached" });
  await conclusion();
  assert.deepEqual(boite().indesirables, ["Fil C"]);
  const [revenus, restants] = await totaux();
  await ouvrir("Réception");
  await ligne("Fil B").waitFor();
  assert.equal(await page.locator("main [data-fil]").count(), revenus);

  // Refuser le nouvel expéditeur laisse sa lettre où elle est, hors des Indésirables.
  for (let essai = 0; (await decisionsPour(DEMARCHEUR)) === 0; essai++) {
    assert(essai < 150, "La lettre du nouvel expéditeur n’a pas été relevée.");
    await page.waitForTimeout(100);
  }
  await page.goto(new URL("/nouveaux-expediteurs", base).href);
  const demarcheur = page.getByRole("article", { name: DEMARCHEUR, exact: true });
  const decision = page.waitForResponse(
    (reponse) =>
      reponse.url().endsWith("/screener/decisions") &&
      reponse.request().method() === "POST",
  );
  await demarcheur.getByRole("button", { name: "Non", exact: true }).click();
  assert.equal((await decision).status(), 200);
  const fin = boite();
  assert(fin.reception.includes("Offre"));
  assert.deepEqual(await totaux(), [revenus, restants]);
  const refusees = fin.indesirables.filter((objet) => objet === "Offre").length;
  console.log(
    JSON.stringify({
      laisses,
      indesirables,
      decisions,
      revenus,
      restants,
      refusees,
    }),
  );
} finally {
  await navigateur.close();
}
