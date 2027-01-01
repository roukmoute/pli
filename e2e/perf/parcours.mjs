// Les parcours chronométrés du tableau du cahier. Chacun prépare sa boîte, s’échauffe,
// puis mesure ses répétitions sous le profil réseau de référence.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { connecter, passerVisite } from "../../bench/navigateur.mjs";
import { observerRequetes, retour } from "../../bench/observer-retour.mjs";
import { racine } from "../banc.mjs";
import { activerBoite, boites, serveur } from "./banc.mjs";
import { brider, confirmation, decouper, instrumenter, repeter, repos } from "./mesures.mjs";

const FENETRE = { width: 1440, height: 900 };
const RECHERCHES = ["facture", "réunion projet", "dupont", "devis cantine théâtre", "rapport", "fact"];

/** Ligne de liste dont l’objet est exactement celui-ci (« n°1 » n’est pas « n°12 »). */
const rangee = (page, objet) =>
  page.locator("main [data-fil]").filter({ hasText: new RegExp(`${objet}(?!\\d)`) }).first();

async function pageMesuree(contexte) {
  const page = await contexte.newPage();
  page.setDefaultTimeout(20_000);
  await observerRequetes(page);
  await instrumenter(page);
  await brider(page);
  return page;
}

/** La première ligne visible de la liste, datée dès le chargement de la page. */
async function guetterPremiereLigne(page) {
  await page.addInitScript(() => {
    const guetter = () => {
      if (window.__visible?.("main [data-fil]"))
        requestAnimationFrame((rendu) => {
          window.__premiere ??= rendu;
        });
      else requestAnimationFrame(guetter);
    };
    requestAnimationFrame(guetter);
  });
}

async function lireApi(page, chemin) {
  const reponse = await page.request.get(new URL(`/api/v1/${chemin}`, page.url()).href);
  if (!reponse.ok()) throw new Error(`${chemin} : HTTP ${reponse.status()}`);
  return reponse.json();
}

/** Attend que l’import de la Réception soit terminé. */
async function attendreImport(page) {
  for (let essai = 0; essai < 600; essai += 1) {
    if (!(await lireApi(page, "views/reception")).couverture.import_en_cours) return;
    await pause(100);
  }
  throw new Error("L’import de la Réception ne se termine pas.");
}

/** Une boîte neuve de `nombre` lettres, rattachée dans une page mesurée, son import fini. */
async function rattacher(navigateur, banc, prefixe, nombre) {
  const { adresse } = boites("boite", prefixe, nombre);
  const contexte = await navigateur.newContext({ viewport: FENETRE });
  const page = await pageMesuree(contexte);
  await connecter(page, banc.base, adresse, adresse);
  await rangee(page, `Lettre n°${nombre}`).waitFor();
  await attendreImport(page);
  await activerBoite(page);
  return { adresse, contexte, page };
}

/** Ouvre une lettre de la liste ; le rendu est le chargement du cadre qui porte son texte. */
function ouvrir(page, objet, texte) {
  return rangee(page, objet).evaluate(
    (ligne, texte) =>
      window.__mesurer(
        ligne,
        (e) => e.click(),
        (clic) => window.__charges.some((c) => c.temps >= clic && c.texte.includes(texte)),
      ),
    texte,
  );
}

async function revenir(page) {
  await page.getByRole("button", { name: /Retour/ }).click();
  await page.locator("main [data-fil]").first().waitFor();
}

async function avecDecoupe(page, mesure, externe = false) {
  return { ...mesure, ...(await decouper(page, mesure.clic, mesure.rendu_contenu, externe)) };
}

export async function retourReception(navigateur, banc, conditions) {
  const { contexte, page } = await rattacher(navigateur, banc, "retour", 60);
  try {
    return await repeter("retour_reception", conditions("chaud", "boite-60"), async () => {
      await ouvrir(page, "Lettre n°60", "Texte de la lettre n°60.");
      await repos(page);
      return avecDecoupe(page, await retour(page.getByRole("button", { name: /Retour/ })));
    });
  } finally {
    await contexte.close();
  }
}

export async function ouvrirFil(navigateur, banc, conditions) {
  const { contexte, page } = await rattacher(navigateur, banc, "ouverture", 60);
  try {
    // L’échauffement ouvre chaque lettre deux fois : leur corps est ensuite en cache.
    return await repeter("ouvrir_fil", conditions("chaud", "boite-60"), async (rang) => {
      const numero = 56 + (rang % 5);
      await repos(page);
      const mesure = await ouvrir(page, `Lettre n°${numero}`, `Texte de la lettre n°${numero}.`);
      const decoupe = await avecDecoupe(page, mesure);
      await revenir(page);
      return decoupe;
    });
  } finally {
    await contexte.close();
  }
}

export async function supprimer(navigateur, banc, conditions) {
  const { contexte, page } = await rattacher(navigateur, banc, "suppression", 130);
  try {
    return await repeter("supprimer", conditions("chaud", "boite-130"), async (rang) => {
      const objet = `Lettre n°${130 - rang}`;
      await page.getByRole("checkbox", { name: `Sélectionner ${objet}`, exact: true }).check();
      await repos(page);
      const ligne = await rangee(page, objet).elementHandle();
      const bouton = await page.getByRole("button", { name: "Supprimer la sélection" }).elementHandle();
      const mesure = await page.evaluate(
        ([ligne, bouton]) =>
          window.__mesurer(
            bouton,
            (b) => b.click(),
            () => !ligne.isConnected || ligne.getBoundingClientRect().height === 0,
          ),
        [ligne, bouton],
      );
      const confirmee = await confirmation(page, mesure.clic, "POST", /\/api\/v1\/operations/);
      return { ...(await avecDecoupe(page, mesure)), confirmation_distante: confirmee };
    });
  } finally {
    await contexte.close();
  }
}

/** Page ouverte caches vides : seul le cookie de session reste. */
export async function premierePage(navigateur, banc, conditions) {
  const { contexte } = await rattacher(navigateur, banc, "froid", 60);
  const cookies = await contexte.cookies();
  await contexte.close();
  return repeter("premiere_page", conditions("froid_serveur_pret", "boite-60"), async () => {
    const vierge = await navigateur.newContext({
      viewport: FENETRE,
      storageState: { cookies, origins: [] },
    });
    try {
      const page = await pageMesuree(vierge);
      await guetterPremiereLigne(page);
      await page.goto(new URL("/reception", banc.base).href);
      const rendu = await (await page.waitForFunction(() => window.__premiere)).jsonValue();
      const origine = await page.evaluate(() => new Date(performance.timeOrigin).toISOString());
      return avecDecoupe(page, { clic: 0, rendu_contenu: rendu, origine_utc: origine });
    } finally {
      await vierge.close();
    }
  });
}

/** Premier rattachement d’une boîte neuve : de la connexion à la première ligne lisible. */
export async function premierRattachement(navigateur, banc, conditions) {
  return repeter("premiere_page", conditions("premier_rattachement", "boite-60"), async () => {
    const { adresse } = boites("boite", "rattachement", 60);
    const contexte = await navigateur.newContext({ viewport: FENETRE });
    try {
      const page = await pageMesuree(contexte);
      await guetterPremiereLigne(page);
      await page.goto(new URL("/reception", banc.base).href);
      await page.getByLabel("Adresse de messagerie").fill(adresse);
      await page.getByLabel("Secret de messagerie").fill(adresse);
      const clic = await page.getByRole("button", { name: "Se connecter" }).evaluate((b) => {
        const clic = performance.now();
        b.click();
        return clic;
      });
      await passerVisite(page);
      const rendu = await (await page.waitForFunction(() => window.__premiere)).jsonValue();
      const vue = await lireApi(page, "views/reception");
      const origine = await page.evaluate(() => new Date(performance.timeOrigin).toISOString());
      return {
        ...(await avecDecoupe(page, { clic, rendu_contenu: rendu, origine_utc: origine })),
        progression: { import_en_cours: vue.couverture.import_en_cours },
      };
    } finally {
      await contexte.close();
    }
  });
}

/** Premier Python qui sait ouvrir SQLite : celui de pyenv, par exemple, ne le sait pas. */
function pythonSqlite() {
  for (const python of ["python3", "/usr/bin/python3"]) {
    try {
      execFileSync(python, ["-c", "import sqlite3"], { stdio: "ignore" });
      return python;
    } catch {
      // Essayer le suivant.
    }
  }
  throw new Error("Aucun Python avec sqlite3 pour garnir la base.");
}

/** Recherche sur 110 000 lettres fictives, index chaud : de la validation aux résultats. */
export async function rechercher(navigateur, conditions) {
  const jeton = "07".repeat(32);
  const outil = join(racine, "e2e/perf/cent_mille.py");
  const banc = await serveur(async (dossier) => {
    execFileSync(pythonSqlite(), ["-B", outil, dossier, jeton], {
      stdio: ["ignore", "ignore", "inherit"],
    });
  });
  // Chromium refuse d’y poser un cookie Secure en HTTP : la session passe en en-tête.
  const contexte = await navigateur.newContext({
    viewport: FENETRE,
    extraHTTPHeaders: { Cookie: `__Host-pli_session=${jeton}` },
  });
  try {
    const page = await pageMesuree(contexte);
    await page.goto(new URL("/reception", banc.base).href);
    await page.getByRole("button", { name: "Rechercher" }).waitFor();
    return await repeter("recherche", conditions("chaud", "110000-fictives"), async (rang) => {
      // La validation suit la saisie avant la recherche différée de la liste courte.
      await repos(page);
      await page.getByRole("button", { name: "Rechercher" }).click();
      const champ = page.getByRole("searchbox", { name: /^Rechercher dans/ }).first();
      await champ.fill(RECHERCHES[rang % RECHERCHES.length]);
      const mesure = await champ.evaluate((element) =>
        window.__mesurer(
          element,
          (e) => e.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
          () =>
            location.pathname === "/recherche" &&
            window.__visible("main ul[aria-label='Résultats'] li"),
        ),
      );
      const decoupe = await avecDecoupe(page, mesure);
      await page.getByRole("button", { name: "Effacer la recherche" }).click();
      await page.waitForURL((url) => url.pathname !== "/recherche");
      return decoupe;
    });
  } finally {
    await contexte.close();
    await banc.arreter();
  }
}

/** Accepte en Réception un expéditeur arrivé après le rattachement. */
async function admettre(page, adresse, expediteur) {
  boites("livrer", adresse, "Présentation", `Fournisseur <${expediteur}>`);
  const chemin = `screener/decisions?${new URLSearchParams({ adresse: expediteur })}`;
  for (let essai = 0; essai < 200; essai += 1) {
    const reponse = await page.request.get(new URL(`/api/v1/${chemin}`, page.url()).href);
    if (reponse.ok()) {
      const { revision } = await reponse.json();
      const decision = await page.request.post(new URL("/api/v1/screener/decisions", page.url()).href, {
        data: { adresse: expediteur, decision: "accepte", destination: "reception", revision_attendue: revision },
      });
      if (!decision.ok()) throw new Error(`Décision : HTTP ${decision.status()}`);
      return;
    }
    await pause(100);
  }
  throw new Error("L’expéditeur n’arrive pas au tri.");
}

/** Lettre livrée à la messagerie : de la fin de son envoi à son objet visible. */
export async function notification(navigateur, banc, conditions) {
  const { adresse, contexte, page } = await rattacher(navigateur, banc, "direct", 20);
  const expediteur = `fournisseur-${Date.now()}@recette.test`;
  try {
    await admettre(page, adresse, expediteur);
    await page.locator("main [data-fil]").filter({ hasText: "Présentation" }).waitFor();
    const origine = await page.evaluate(() => performance.timeOrigin);
    return await repeter("notification", conditions("chaud", "boite-20"), async (rang) => {
      const objet = `Arrivée ${String(rang).padStart(3, "0")}`;
      const guet = page.evaluate((objet) => window.__guetter("main [data-fil]", objet), objet);
      const { envoye } = boites("livrer", adresse, objet, `Fournisseur <${expediteur}>`);
      const rendu = await guet;
      const mesure = {
        clic: envoye - origine,
        rendu_contenu: rendu,
        origine_utc: new Date(origine).toISOString(),
      };
      return avecDecoupe(page, mesure, true);
    });
  } finally {
    await contexte.close();
  }
}

/** Accepter un expéditeur : réaction locale, confirmation durable et autre onglet. */
export async function accepterExpediteur(navigateur, banc, conditions) {
  const { adresse, contexte, page } = await rattacher(navigateur, banc, "tri", 20);
  try {
    boites("expediteurs", adresse, 110);
    for (let essai = 0; essai < 600; essai += 1) {
      if ((await lireApi(page, "screener")).senders.length >= 110) break;
      await pause(100);
    }
    const autre = await pageMesuree(contexte);
    await autre.addInitScript(() => {
      window.__retires = {};
      new MutationObserver((mutations) => {
        for (const mutation of mutations)
          for (const noeud of mutation.removedNodes)
            if (noeud instanceof Element)
              for (const article of [noeud, ...noeud.querySelectorAll("article[aria-label]")])
                if (article.matches("article[aria-label]"))
                  window.__retires[article.getAttribute("aria-label")] ??= performance.now();
      }).observe(document, { childList: true, subtree: true });
    });
    for (const onglet of [page, autre]) {
      await onglet.goto(new URL("/nouveaux-expediteurs", banc.base).href);
      await onglet.locator("main article").first().waitFor();
    }
    const [ici, ailleurs] = await Promise.all(
      [page, autre].map((onglet) => onglet.evaluate(() => performance.timeOrigin)),
    );
    return await repeter("accepter_expediteur", conditions("chaud", "boite-20"), async () => {
      // Un onglet en arrière-plan ne peint plus : celui qui agit revient devant. L’autre
      // date la disparition par ses mutations, sans attendre de frame.
      await page.bringToFront();
      await repos(page);
      const article = page.locator("main article").first();
      const expediteur = await article.getAttribute("aria-label");
      const mesure = await article.getByRole("button", { name: "Oui", exact: true }).evaluate(
        (bouton, expediteur) =>
          window.__mesurer(
            bouton,
            (b) => b.click(),
            () =>
              !window.__visible(`main article[aria-label="${CSS.escape(expediteur)}"]`),
          ),
        expediteur,
      );
      const confirmee = await confirmation(page, mesure.clic, "POST", /\/api\/v1\/screener\/decisions/);
      const vu = await (
        await autre.waitForFunction((cle) => window.__retires[cle], expediteur)
      ).jsonValue();
      return {
        ...(await avecDecoupe(page, mesure)),
        confirmation_distante: confirmee,
        autres_onglets: ailleurs + vu - ici,
      };
    });
  } finally {
    await contexte.close();
  }
}
