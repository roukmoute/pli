// Sonde d’acceptation de la carte « Parcourir une conversation au clavier » : Entrée ouvre
// le fil, les flèches passent d’un en-tête à l’autre, Entrée déplie une lettre antérieure
// sans faire sauter la lecture, Retour place le focus sur la ligne venue à la place du
// dernier non-lu, et une réponse nouvelle ramène le fil lu dans Nouveaux.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const banc = (...args) =>
  execFileSync("python3", ["-B", fileURLToPath(new URL("./conversation.py", import.meta.url)), ...args], {
    encoding: "utf8",
  }).trim();
const boite = banc("boite");

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(15000);
  await connecter(page, base, boite, boite, true);
  // Chaque lettre se lit à l’ouverture de son corps : le serveur confirme sa lecture.
  const lues = new Set();
  page.on("response", (reponse) => {
    const url = new URL(reponse.url());
    if (reponse.request().method() === "POST" && url.pathname.endsWith("/open") && reponse.ok())
      lues.add(url.pathname);
  });
  const ligne = (sujet) => page.locator("[data-fil]", { hasText: sujet });
  const section = (sujet) => ligne(sujet).evaluate((el) => el.closest("section")?.dataset.section);
  await ligne("Atelier du jeudi").waitFor();
  assert.equal(await section("Plan du verger"), "nouveaux");
  assert.equal(await section("Atelier du jeudi"), "deja_vus");

  // Entrée ouvre le fil de la ligne au focus.
  await ligne("Plan du verger").focus();
  await page.keyboard.press("Enter");
  await page.getByRole("heading", { name: "Plan du verger", level: 1 }).waitFor();
  const entree = Number(new URL(page.url()).pathname.startsWith("/fil/"));

  // Les flèches mènent du dernier en-tête au premier.
  const entetes = page.locator("main button[data-lettre]");
  await entetes.nth(2).waitFor();
  assert.equal(await entetes.count(), 3);
  // La dernière lettre, ouverte d’office, a pris toute sa hauteur.
  await page.frameLocator("main iframe").last().getByText("Lettre 3, ligne 80 du plan.").waitFor();
  await entetes.nth(2).focus();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  const premier = entetes.nth(0);
  const fleches = Number(await premier.evaluate((el) => el === document.activeElement));

  // Entrée déplie cette lettre antérieure ; son en-tête reste où il était. La lecture
  // le place à 200 px du haut, avec de quoi défiler des deux côtés. Les cadres des
  // lettres prennent leur hauteur après leur texte, plus tard sur une machine chargée :
  // le fil doit d’abord défiler.
  assert.equal(await premier.getAttribute("aria-expanded"), "false");
  await page.waitForFunction(() => {
    const zone = document.querySelector("main button[data-lettre]")?.closest("main");
    return Boolean(zone) && zone.scrollHeight > zone.clientHeight;
  });
  await premier.evaluate((el) => {
    const zone = el.closest("main");
    zone.scrollTop += el.getBoundingClientRect().top - zone.getBoundingClientRect().top - 200;
  });
  await page.waitForTimeout(150);
  const haut = () => premier.evaluate((el) => el.getBoundingClientRect().top);
  const avant = await haut();
  await page.keyboard.press("Enter");
  await page.waitForFunction(
    () => document.activeElement?.getAttribute("aria-expanded") === "true",
  );
  // Le corps arrive dans son cadre : la mesure attend qu’il ait pris sa hauteur.
  await page.waitForTimeout(800);
  const deplie = Number((await premier.getAttribute("aria-expanded")) === "true");
  const saut = Math.round(Math.abs((await haut()) - avant));
  // La lettre du milieu se lit aussi au clavier : le fil n’a plus rien de non lu.
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.waitForFunction(
    () => document.activeElement?.getAttribute("aria-expanded") === "true",
  );
  const fin = Date.now() + 15000;
  while (lues.size < 3 && Date.now() < fin) await page.waitForTimeout(100);
  assert.equal(lues.size, 3, [...lues].join(" "));

  // Le dernier non-lu vide Nouveaux. Retour conserve le focus à la première place,
  // désormais occupée par le fil lu en dernier, devant le courrier arrivé après lui.
  await page.getByRole("button", { name: /Retour/ }).click();
  await page.waitForFunction(() => document.activeElement instanceof HTMLElement && "fil" in document.activeElement.dataset);
  await page.waitForFunction(() => !document.querySelector('[data-section="nouveaux"] [data-fil]'));
  const voisin = Number(
    await page.evaluate(() => {
      const actif = document.activeElement;
      const [premiere, seconde] = document.querySelectorAll('[data-section="deja_vus"] [data-fil]');
      return actif === premiere && actif.textContent.includes("Plan du verger") &&
        seconde.textContent.includes("Atelier du jeudi");
    }),
  );

  const enTete = () =>
    page.waitForFunction(
      () =>
        document
          .querySelector('[data-section="nouveaux"] [data-fil]')
          ?.textContent.includes("Plan du verger"),
      undefined,
      { timeout: 30000 },
    );
  // La première réponse d’Élise, jamais admise, attend au tri ; son acceptation la
  // fait entrer et ramène le fil lu en tête des Nouveaux.
  assert.equal(await section("Plan du verger"), "deja_vus");
  banc("repondre", boite, "4");
  await page.goto(new URL("/nouveaux-expediteurs", base).href);
  const elise = page.getByRole("article", { name: "elise@recette.test", exact: true });
  await elise.waitFor({ timeout: 30000 });
  const decision = page.waitForResponse(
    (r) => r.url().endsWith("/api/v1/screener/decisions") && r.request().method() === "POST",
  );
  await elise.getByRole("button", { name: "Oui", exact: true }).click();
  assert.equal((await decision).status(), 200);
  await page.goto(new URL("/reception", base).href);
  await enTete();
  const admise = Number((await section("Plan du verger")) === "nouveaux");

  // Relu, le fil rejoint les Déjà vus ; liste ouverte, la réponse suivante, admise, le
  // ramène en tête des Nouveaux.
  await ligne("Plan du verger").click();
  await page.getByRole("heading", { name: "Plan du verger", level: 1 }).waitFor();
  const avantRelecture = lues.size;
  const finRelecture = Date.now() + 15000;
  while (lues.size === avantRelecture && Date.now() < finRelecture) await page.waitForTimeout(100);
  await page.getByRole("button", { name: /Retour/ }).click();
  await page.waitForFunction(
    () => !document.querySelector('[data-section="nouveaux"] [data-fil]'),
  );
  banc("repondre", boite, "5");
  await enTete();
  const nouveaux = Number((await section("Plan du verger")) === "nouveaux");

  console.log(JSON.stringify({ entree, fleches, deplie, saut, voisin, admise, nouveaux }));
} finally {
  await navigateur.close();
}
