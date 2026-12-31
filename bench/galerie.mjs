// Sonde d’acceptation de la galerie « Pièces du courrier » : le PDF du jeu de base et sa
// lettre source, les filtres combinés, l’expéditeur en attente au tri, une autre boîte, et
// le code de la page Fichiers hors du chargement initial.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const chemin = (nom) => fileURLToPath(new URL(nom, import.meta.url));
const banc = (...args) =>
  execFileSync("python3", ["-B", chemin("./galerie.py"), ...args], {
    encoding: "utf8",
  }).trim();
// Identifiants fictifs de la boîte de recette.
const alice = "alice@recette.test";
const secret = "alice-test";
// Chemin de l’API de la galerie, tel que le code de la page l’écrit.
const ROUTE = "/files/attachments";

const cartes = (page) =>
  page.getByRole("list", { name: "Pièces du courrier" }).getByRole("listitem");
const carte = (page, nom) =>
  cartes(page).filter({ has: page.getByText(nom, { exact: true }) });

// La galerie a répondu à sa dernière demande et l’a rendue.
async function attendreGalerie(page, geste) {
  const [reponse] = await Promise.all([
    page.waitForResponse((r) => r.url().includes(`/api/v1${ROUTE}`)),
    geste(),
  ]);
  assert.equal(reponse.status(), 200, await reponse.text());
  await pause(200);
}
async function noms(page) {
  return cartes(page).locator("strong").allTextContents();
}
async function attendre(lire, delai = 30000) {
  const fin = Date.now() + delai;
  while (Date.now() < fin) {
    if (await lire()) return;
    await pause(250);
  }
  throw new Error("Condition jamais atteinte.");
}

const navigateur = await ouvrirNavigateur();
try {
  // Une boîte jetable reçoit un PDF de la même caisse : sa propre galerie le montre. La
  // boîte d’Alice, partagée par toute la recette, n’est que lue.
  const voisine = banc("boite");
  const autre = await navigateur.newPage();
  autre.setDefaultTimeout(15000);
  await connecter(autre, base, voisine, voisine, true);
  await attendre(async () => {
    await attendreGalerie(autre, () => autre.goto(new URL("/fichiers", base).href));
    return (await carte(autre, "plan-voisin.pdf").count()) === 1;
  });

  const page = await navigateur.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(15000);
  // Chaque script reçu, et s’il porte le code de la galerie.
  const scripts = [];
  const lectures = [];
  page.on("response", (reponse) => {
    const url = reponse.url();
    if (!url.includes("/assets/") || !url.endsWith(".js")) return;
    lectures.push(
      reponse.text().then((texte) => scripts.push({ url, galerie: texte.includes(ROUTE) })),
    );
  });
  const charges = async () => {
    await page.waitForLoadState("networkidle");
    await Promise.all(lectures);
    return scripts.filter((s) => s.galerie).length;
  };
  await connecter(page, base, alice, secret, true);
  await page.locator("[data-fil]").first().waitFor();
  const initial = await charges();

  // Le menu mène à la galerie, dont le code arrive à part.
  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await attendreGalerie(page, () =>
    page
      .getByRole("dialog", { name: "Menu" })
      .getByRole("link", { name: "Tous les fichiers", exact: true })
      .click(),
  );
  await page.getByRole("heading", { name: "Fichiers", level: 1 }).waitFor();
  await attendre(async () => {
    if ((await carte(page, "recu.pdf").count()) === 1) return true;
    await attendreGalerie(page, () => page.reload());
    return false;
  });
  const decoupe = (await charges()) - initial;
  const pdf = await carte(page, "recu.pdf").count();

  // Le lien de la pièce ouvre sa lettre source ; Retour revient à la galerie.
  await carte(page, "recu.pdf")
    .getByRole("link", { name: /^Ouvrir le message source/ })
    .click();
  await page.getByRole("heading", { name: "Reçu de la librairie", level: 1 }).waitFor();
  const source = 1;
  await attendreGalerie(page, () =>
    page.getByRole("button", { name: /Retour/ }).click(),
  );

  // Type et expéditeur se combinent.
  const choisir = (libelle, valeur) =>
    attendreGalerie(page, () =>
      page.getByLabel(libelle, { exact: true }).selectOption(valeur),
    );
  await choisir("Expéditeur", "caisse@recette.test");
  await choisir("Type de fichier", "pdf");
  const combines = (await noms(page)).length;
  assert.deepEqual(await noms(page), ["recu.pdf"]);
  await choisir("Type de fichier", "");
  await choisir("Expéditeur", "carol@recette.test");
  await choisir("Type de fichier", "pdf");
  const croises = (await noms(page)).length;
  await page.getByText("Aucun résultat", { exact: true }).waitFor();
  await choisir("Type de fichier", "image");
  assert.deepEqual(await noms(page), ["timbre.png"]);

  // Chez la voisine, une pièce d’un expéditeur en attente au tri n’apparaît qu’après
  // son acceptation.
  banc("attente", voisine);
  let inconnu;
  await attendre(async () => {
    const tri = await (await autre.request.get(new URL("/api/v1/screener", base).href)).json();
    inconnu = tri.senders?.find((s) => s.address.startsWith("inconnu-"))?.address;
    return Boolean(inconnu);
  });
  await attendreGalerie(autre, () => autre.goto(new URL("/fichiers", base).href));
  const tri = await carte(autre, "attente.pdf").count();
  assert.equal(await carte(autre, "plan-voisin.pdf").count(), 1);
  await autre.goto(new URL("/nouveaux-expediteurs", base).href);
  const reponse = autre.waitForResponse(
    (r) => r.url().endsWith("/api/v1/screener/decisions") && r.request().method() === "POST",
  );
  await autre
    .getByRole("article", { name: inconnu, exact: true })
    .getByRole("button", { name: "Oui", exact: true })
    .click();
  assert.equal((await reponse).status(), 200);
  await attendreGalerie(autre, () => autre.goto(new URL("/fichiers", base).href));
  const acceptee = await carte(autre, "attente.pdf").count();

  // Aucune des deux boîtes ne voit les pièces de l’autre.
  await attendreGalerie(page, () => page.goto(new URL("/fichiers", base).href));
  const autre_boite =
    (await carte(page, "plan-voisin.pdf").count()) + (await carte(autre, "recu.pdf").count());
  assert.equal(await carte(page, "recu.pdf").count(), 1);

  console.log(
    JSON.stringify({ pdf, source, combines, croises, tri, acceptee, autre_boite, initial, decoupe }),
  );
} finally {
  await navigateur.close();
}
