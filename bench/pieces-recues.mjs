import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const outil = fileURLToPath(new URL("./recues.py", import.meta.url));
const banc = (...args) =>
  execFileSync("python3", ["-B", outil, ...args], { encoding: "utf8" }).trim();
const adresse = banc("--preparer");
const empreintes = JSON.parse(banc("--empreintes"));
const empreinte = (octets) => createHash("sha256").update(octets).digest("hex");
const captures = process.env.PLI_CAPTURE_PIECES_RECUES;

const navigateur = await ouvrirNavigateur();
try {
  const contexte = await navigateur.newContext({
    acceptDownloads: true,
    viewport: { width: 1280, height: 900 },
  });
  contexte.setDefaultTimeout(12000);
  const page = await contexte.newPage();
  await connecter(page, base, adresse, adresse);
  const demandes = [];
  page.on("request", (r) => {
    if (r.url().includes("/parts/")) demandes.push(r.url());
  });
  const bouton = (nom) => page.getByRole("button", { name: nom, exact: true });
  await page.locator("main [data-fil]", { hasText: "Pièces de recette" }).click();
  await bouton("Télécharger recu.pdf").waitFor();
  // Ouvrir la lettre ne demande aucune pièce.
  const requetes = demandes.length;
  if (captures) await page.screenshot({ path: join(captures, "pieces-du-courrier.png") });

  async function telecharger(nom) {
    const [telechargement] = await Promise.all([
      page.waitForEvent("download"),
      bouton(`Télécharger ${nom}`).click(),
    ]);
    assert.equal(telechargement.suggestedFilename(), nom);
    return empreinte(await readFile(await telechargement.path()));
  }
  const identiques = Number((await telecharger("recu.pdf")) === empreintes["recu.pdf"]);

  // La grande pièce arrive par morceaux : sa barre d’avancement passe par plusieurs paliers.
  await page.evaluate(() => {
    window.paliers = new Set();
    new MutationObserver(() => {
      for (const barre of document.querySelectorAll("progress"))
        if (barre.value > 0 && barre.value < barre.max) window.paliers.add(barre.value);
    }).observe(document.body, { subtree: true, childList: true, attributes: true });
  });
  const grandes = Number((await telecharger("mesures.bin")) === empreintes["mesures.bin"]);
  const flux = Number((await page.evaluate(() => window.paliers.size)) > 1);

  // Une page ou un dessin reçus ne sont jamais montrés : ce sont de simples fichiers.
  const fil = new URL(page.url()).pathname.split("/")[2];
  const api = (chemin) => new URL(`/api/v1${chemin}`, base).href;
  const [lettre] = await (await page.request.get(api(`/threads/${fil}`))).json();
  const corps = await (await page.request.get(api(`/messages/${lettre.id}`))).json();
  const partie = (nom) => corps.contenu.pieces.find((p) => p.nom === nom).partie;
  const adressePiece = (nom) => api(`/messages/${lettre.id}/parts/${partie(nom)}`);
  let inertes = 0;
  for (const nom of ["page.html", "dessin.svg"]) {
    const reponse = await page.request.get(adressePiece(nom));
    const entetes = reponse.headers();
    if (
      entetes["content-type"] === "application/octet-stream" &&
      entetes["content-disposition"].startsWith("attachment") &&
      (await bouton(`Aperçu ${nom}`).count()) === 0
    )
      inertes++;
  }

  // L’aperçu d’une image s’ouvre dans un cadre sans droits.
  await bouton("Aperçu timbre.png").click();
  const dialogue = page.getByRole("dialog", { name: "timbre.png" });
  const cadre = dialogue.locator("iframe");
  await cadre.waitFor();
  await page.frameLocator("dialog iframe").locator("img").waitFor();
  const apercus = Number((await cadre.getAttribute("sandbox")) === "");
  if (captures) await page.screenshot({ path: join(captures, "apercu-image.png") });
  const croix = dialogue.getByRole("button", { name: "Fermer l’aperçu" });
  const fenetre = await dialogue.boundingBox();
  const cible = await croix.boundingBox();
  assert(cible.width >= 44 && cible.height >= 44);
  assert(cible.y - fenetre.y < 24 && fenetre.x + fenetre.width - cible.x - cible.width < 24);
  assert(cible.y + cible.height <= (await cadre.boundingBox()).y);
  await croix.click();
  await dialogue.waitFor({ state: "detached" });

  // Le titre fait partie du lecteur. Un clic sur le fond ferme le PDF et rend la lettre.
  await bouton("Aperçu recu.pdf").click();
  const pdf = page.getByRole("dialog", { name: "recu.pdf" });
  await pdf.getByRole("heading", { name: "recu.pdf" }).click();
  assert(await pdf.isVisible());
  await page.mouse.click(5, 450);
  await pdf.waitFor({ state: "detached" });
  assert(await bouton("Aperçu recu.pdf").isVisible());

  // Une autre boîte ne lit pas la pièce de celle-ci.
  const autre = await navigateur.newContext();
  autre.setDefaultTimeout(12000);
  const etrangere = await autre.newPage();
  const intrus = banc("--intrus");
  await connecter(etrangere, base, intrus, intrus);
  const refus = (await etrangere.request.get(adressePiece("recu.pdf"))).status();
  await autre.close();

  console.log(
    JSON.stringify({ requetes, identiques, grandes, flux, inertes, refus, apercus }),
  );
} finally {
  await navigateur.close();
}
