// Sonde d’acceptation de la carte « Travailler au clavier et au lecteur d’écran ». Au clavier
// seul : connexion, recherche, lecture, réponse et archivage ; les lettres tapées dans un
// champ y restent, « réunion » compris ; puis Échap referme chaque surimpression et rend le
// focus à son déclencheur.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { observerChargement, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const banc = (...args) =>
  execFileSync("python3", ["-B", fileURLToPath(new URL("./conversation.py", import.meta.url)), ...args], {
    encoding: "utf8",
  }).trim();
const boite = banc("boite");
// Neuve, la boîte n’a pas de dossier d’archives : le premier archivage en demande un.
banc("dossier", boite, "Archives");

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(15000);
  const auFocus = (cible) => cible.evaluate((el) => el === document.activeElement);
  // Avance à la tabulation jusqu’à l’élément visé, comme au clavier seul.
  async function tabuler(cible, limite = 80) {
    for (let fois = 0; fois < limite; fois++) {
      if (await auFocus(cible)) return;
      await page.keyboard.press("Tab");
    }
    throw new Error("La tabulation n’atteint jamais l’élément visé.");
  }
  const lettres = (texte) => (texte.match(/[rs]/giu) || []).length;

  // Connexion, recherche, lecture, réponse et archivage, au clavier seul.
  const chargement = observerChargement(page);
  await page.goto(new URL("/reception", base).href);
  await tabuler(page.getByLabel("Adresse de messagerie"));
  await page.keyboard.type(boite);
  await page.keyboard.press("Tab");
  await page.keyboard.type(boite);
  await page.keyboard.press("Enter");
  await tabuler(page.getByRole("button", { name: "Passer la visite" }));
  await page.keyboard.press("Enter");
  // Sans la liste, l’erreur décrit la page : texte, requêtes en cours ou échouées, console.
  await page
    .locator("[data-fil]", { hasText: "Plan du verger" })
    .waitFor()
    .catch(async (erreur) => {
      throw new Error(`${erreur.message}\n${await chargement.rapport()}`, { cause: erreur });
    });
  await page.keyboard.press("s");
  const champ = page.getByRole("searchbox");
  await champ.waitFor();
  await page.keyboard.type("verger");
  let tapees = lettres(await champ.inputValue());
  await page.keyboard.press("Enter");
  const resultats = page.locator("main [data-resultat]");
  await resultats.first().waitFor();
  await page.keyboard.press("j");
  await page.keyboard.press("Enter");
  await page.getByRole("heading", { name: "Plan du verger", level: 1 }).waitFor();
  await page.keyboard.press("r");
  const corps = page.getByRole("textbox", { name: "Contenu du message" });
  await corps.waitFor();
  const texte = "réunion sur rendez-vous, Salle R";
  await page.keyboard.type(texte);
  const ecrit = await corps.innerText();
  tapees += ecrit.includes(texte) ? lettres(texte) : 0;
  const reunion = Number(/(^|\s)réunion(\s|$)/u.test(ecrit));
  await tabuler(page.getByRole("button", { name: "Envoyer", exact: true }));
  await page.keyboard.press("Enter");
  await page.getByText("Accepté par le serveur.").waitFor();
  await tabuler(page.getByRole("button", { name: "Archiver le fil" }));
  await page.keyboard.press("Enter");
  // Si la messagerie ne désigne pas ses archives, leur dossier se choisit au clavier.
  const choix = page.getByRole("dialog", { name: "Dossier des archives" });
  const titre = page.getByRole("heading", { name: "Résultats", level: 1 });
  await choix.or(titre).first().waitFor();
  if (await choix.isVisible()) {
    await tabuler(page.getByRole("button", { name: "Archives", exact: true }));
    await page.keyboard.press("Enter");
  }
  await titre.waitFor();
  // Le titre paraît avant les résultats : le focus les rejoint une fois la liste prête.
  await page
    .waitForFunction(() => document.activeElement?.closest("main"), null, { timeout: 15000 })
    .catch(() => undefined);
  const focus = await page.evaluate(() =>
    document.activeElement?.closest("main") ? "" : (document.activeElement?.outerHTML ?? "").slice(0, 200),
  );
  if (focus) throw new Error(`Le focus a quitté les résultats pour ${focus}`);
  // Le fil a quitté la Réception, côté serveur aussi : la messagerie a confirmé l’archivage.
  // Une opération coupée par le réseau repart avec un délai croissant : l’attente le permet.
  let archive = false;
  for (const fin = Date.now() + 45000; !archive && Date.now() < fin; ) {
    const reponse = await page.request.get(new URL("/api/v1/views/reception", base).href);
    const vue = await reponse.json();
    archive = ![...vue.nouveaux, ...vue.deja_vus].some((fil) => fil.objet?.includes("Plan du verger"));
    if (!archive) await page.waitForTimeout(250);
  }
  if (!archive)
    throw new Error(`La messagerie n’a pas confirmé l’archivage en 45 s.\n${await chargement.rapport()}`);
  const parcours = 1;

  // Échap referme chaque surimpression et rend le focus à ce qui l’a ouverte.
  let surimpressions = 0;
  async function refermer(ouvrir, declencheur) {
    await ouvrir();
    await page.keyboard.press("Escape");
    await page.waitForTimeout(100);
    surimpressions += Number(await auFocus(declencheur));
  }
  await page.goto(new URL("/reception", base).href);
  const atelier = page.locator("[data-fil]", { hasText: "Atelier du jeudi" });
  await atelier.waitFor();
  await refermer(async () => {
    await page.keyboard.press("h");
    await page.getByRole("dialog").waitFor();
  }, page.getByRole("button", { name: "Menu" }));
  await page.keyboard.press("j");
  await refermer(async () => {
    await page.keyboard.press("?");
    await page.getByRole("dialog", { name: "Raccourcis clavier" }).waitFor();
  }, atelier);
  await refermer(async () => {
    await page.keyboard.press("s");
    await page.getByRole("searchbox").waitFor();
  }, page.getByRole("button", { name: "Rechercher" }));
  await atelier.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("heading", { name: "Atelier du jeudi", level: 1 }).waitFor();
  await refermer(async () => {
    await page.keyboard.press("m");
    await page.getByRole("button", { name: "Déplacer" }).waitFor();
  }, page.getByRole("button", { name: "Plus", exact: true }));
  const resume = page.getByLabel(/^Plus · Actions pour ce message · /);
  await refermer(async () => {
    await resume.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Imprimer" }).waitFor();
    await page.keyboard.press("Tab");
  }, resume);
  await refermer(async () => {
    await resume.focus();
    await page.keyboard.press("Enter");
    const entetes = page.getByRole("button", { name: "Afficher les en-têtes" });
    await entetes.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("region", { name: "Afficher les en-têtes" }).waitFor();
  }, resume);

  console.log(JSON.stringify({ parcours, reunion, lettres: tapees, surimpressions }));
} finally {
  await navigateur.close();
}
