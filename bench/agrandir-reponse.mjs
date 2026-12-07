import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { attendreDepot, connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const outil = fileURLToPath(new URL("./agrandir.py", import.meta.url));
const banc = (...args) =>
  execFileSync("python3", ["-B", outil, ...args], { encoding: "utf8" }).trim();
const adresse = banc("--preparer");
// Lecture directe du dossier Brouillons, sans passer par le webmail.
const deposees = () => JSON.parse(banc(adresse));
const SAISIE = "Entendu, à samedi.";
const COMPLETEE = "Entendu vraiment, à samedi.";
const captures = process.env.PLI_CAPTURE_AGRANDIR;

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({
    viewport: { width: 1280, height: 900 },
  });
  page.setDefaultTimeout(9000);
  // Hors appareil de confiance, la saisie ne part au serveur que sur demande.
  await connecter(page, base, adresse, adresse);
  const commande = (nom) =>
    page.getByRole("button", { name: nom, exact: true });
  const rapide = page.getByRole("region", { name: "Réponse rapide" });
  const corps = page.getByRole("textbox", { name: "Contenu du message" });
  const titre = page.getByRole("heading", { name: "Écrire", level: 1 });
  const texte = async () => (await corps.innerText()).trim();

  await page.locator("main [data-fil]", { hasText: "Le jardin" }).click();
  await commande("Répondre").waitFor();
  const fil = new URL(page.url()).pathname;
  const [preparee] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith("/reply")),
    commande("Répondre").click(),
  ]);
  const reponse = await preparee.json();
  const lettre = `${fil}/message/${encodeURIComponent(reponse.origine.message)}`;
  await rapide.getByText("Réponse à Atelier", { exact: true }).waitFor();
  const identite = await rapide.getByText(/^De /).textContent();
  await corps.click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.type(SAISIE);
  // Le curseur revient juste après « Entendu », devant la virgule.
  for (const _ of ", à samedi.") await page.keyboard.press("ArrowLeft");
  if (captures)
    await page.screenshot({ path: join(captures, "reponse-rapide.png") });

  // La rédaction complète poursuit le même brouillon, avec la même signature.
  await rapide.getByRole("button", { name: "Agrandir", exact: true }).click();
  await titre.waitFor();
  const recus = await page
    .getByRole("button", { name: "Corriger reponses@recette.test" })
    .count();
  const memes = Number(
    new URL(page.url()).pathname === `/ecrire/${reponse.id}` &&
      (await page.locator("form").getByText(/^De /).textContent()) ===
        identite &&
      recus === 1 &&
      (await texte()).startsWith(SAISIE),
  );
  // La frappe suivante arrive là où le curseur se trouvait sous la lettre.
  await page.keyboard.type(" vraiment");
  const curseurs = Number((await texte()).startsWith(COMPLETEE));
  if (captures)
    await page.screenshot({ path: join(captures, "redaction-agrandie.png") });

  // Réduite, la réponse rend son fil sur sa lettre. La commande du fil la
  // rouvre en grand, sans préparer d’autre brouillon.
  await commande("Réduire").click();
  const reprendre = commande("Répondre Brouillon");
  await reprendre.waitFor();
  assert.equal(new URL(page.url()).pathname, lettre);
  await reprendre.click();
  await titre.waitFor();
  assert.equal(new URL(page.url()).pathname, `/ecrire/${reponse.id}`);
  await commande("Réduire").click();
  await reprendre.waitFor();

  // Un autre fil, puis la reprise par le bandeau : rien n’est perdu.
  await page.getByRole("button", { name: /Retour/ }).click();
  await page.locator("main [data-fil]", { hasText: "Autre fil" }).click();
  await page.getByRole("heading", { name: "Autre fil", level: 1 }).waitFor();
  await page
    .getByRole("button", { name: "Reprendre la rédaction · Re: Le jardin" })
    .click();
  await titre.waitFor();
  const reprises = Number((await texte()).startsWith(COMPLETEE));

  // Enregistrée puis fermée, elle rouvre sa lettre d’origine.
  await page.keyboard.press("Control+s");
  await attendreDepot(page, reponse.id, 2);
  await commande("Fermer").click();
  await reprendre.waitFor();
  const retours = Number(new URL(page.url()).pathname === lettre);
  const liste = await page.request.get(new URL("/api/v1/drafts", base).href);
  const serveur = (await liste.json()).brouillons.length;
  const lettres = deposees();
  const brouillons = lettres.length;
  if (brouillons === 1) assert.ok(lettres[0].texte.includes(COMPLETEE));
  console.log(
    JSON.stringify({ memes, curseurs, reprises, brouillons, serveur, retours }),
  );
} finally {
  await navigateur.close();
}
