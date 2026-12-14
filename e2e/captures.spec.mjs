// Recette visuelle de la carte « Comparer le produit aux références HEY et Infomaniak » :
// chaque écran du cahier, aux trois formats de recette, capturé avec ses contrôles
// automatiques. Les images et les contrôles vont dans docs/recette/captures/<jour>/.
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { debordements, FORMATS, fenetre, petitesCibles, reperer, retrouvee } from "../bench/mobile.mjs";
import { connecter } from "../bench/navigateur.mjs";
import { racine } from "./banc.mjs";
import { expect, test } from "./instance.mjs";

const jour = process.env.PLI_CAPTURES_JOUR || new Date().toISOString().slice(0, 10);
const dossier = join(racine, "docs/recette/captures", jour);
const banc = (...args) =>
  execFileSync("python3", ["-B", join(racine, "bench/captures.py"), ...args], {
    cwd: racine,
    encoding: "utf8",
  }).trim();

/** Ordre attendu des actions d’un fil, de la planche de référence. */
const ACTIONS = ["Répondre", "Répondre plus tard", "Mettre de côté", "Plus"];

/** Titres visibles : un seul h1, et aucun niveau sauté en descendant. */
function titres(page) {
  return page.evaluate(() => {
    const visibles = [...document.querySelectorAll("h1, h2, h3, h4, h5, h6")].filter(
      (h) => h.getClientRects().length > 0 && getComputedStyle(h).visibility !== "hidden",
    );
    const niveaux = visibles.map((h) => Number(h.tagName[1]));
    const ecarts = [];
    const uns = niveaux.filter((n) => n === 1).length;
    if (uns !== 1) ecarts.push(`${uns} titres h1`);
    niveaux.forEach((n, i) => {
      if (i > 0 && n > niveaux[i - 1] + 1)
        ecarts.push(`h${n} « ${visibles[i].textContent.trim().slice(0, 30)} » après un h${niveaux[i - 1]}`);
    });
    return ecarts;
  });
}

/** Contrastes insuffisants selon axe-core (WCAG 2.2 AA). */
async function contrastes(page) {
  const { violations } = await new AxeBuilder({ page }).withRules(["color-contrast"]).analyze();
  return violations.flatMap((v) => v.nodes.map((n) => n.target.join(" ")));
}

/** Le premier arrêt de tabulation montre-t-il son focus ? */
async function focus(page) {
  await page.keyboard.press("Tab");
  return page.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return ["aucun élément ne prend le focus"];
    const style = getComputedStyle(el);
    const anneau = style.outlineStyle !== "none" && Number.parseFloat(style.outlineWidth) > 0;
    const ombre = style.boxShadow !== "none";
    const nom = `${el.tagName.toLowerCase()} « ${(el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 30)} »`;
    return anneau || ombre ? [] : [`${nom} sans anneau de focus`];
  });
}

/** L’ordre des actions visibles d’un fil, comparé à la planche. */
async function ordreDesActions(page) {
  const noms = await page.getByRole("main").getByRole("button").evaluateAll((boutons) =>
    boutons
      .filter((b) => b.getClientRects().length > 0)
      .map((b) => (b.getAttribute("aria-label") || b.textContent || "").trim()),
  );
  // La barre d’actions du fil vient en dernier dans la page : chaque action y est la dernière de son nom.
  const rangs = ACTIONS.map((a) => noms.lastIndexOf(a));
  const absentes = ACTIONS.filter((_, i) => rangs[i] < 0);
  if (absentes.length) return [`actions absentes : ${absentes.join(", ")}`];
  return rangs.every((r, i) => i === 0 || r > rangs[i - 1])
    ? []
    : [`ordre ${ACTIONS.map((a, i) => `${a} (${rangs[i]})`).join(", ")}`];
}

for (const format of FORMATS) {
  const taille = `${format.width}x${format.height}`;

  test(`Recette visuelle en ${taille}`, async ({ browser, instance }) => {
    const { base } = instance;
    await mkdir(dossier, { recursive: true });
    // Le relais HTTPS de l’instance présente un certificat jetable.
    const contexte = await browser.newContext({ ...fenetre(format), ignoreHTTPSErrors: true });
    const page = await contexte.newPage();
    const aller = (chemin) => page.goto(new URL(chemin, base).href);
    const controles = {};

    async function capturer(ecran, propres = {}) {
      await page.waitForTimeout(400);
      // Une apparition en cours fausserait la capture et le contraste mesuré.
      await page
        .waitForFunction(
          () =>
            document
              .getAnimations()
              .every((a) => a.playState !== "running" || a.effect?.getTiming().iterations === Infinity),
          null,
          { timeout: 3000 },
        )
        .catch(() => {});
      await page.screenshot({ path: join(dossier, `${ecran}-${taille}.png`) });
      controles[ecran] = {
        titres: await titres(page),
        cibles: format.tactile ? await petitesCibles(page) : [],
        debordements: await debordements(page),
        contrastes: await contrastes(page),
        ...propres,
        focus: await focus(page),
      };
    }

    // Réception vide : une boîte sans lettre, avec un nouvel expéditeur qui attend le tri.
    const vide = banc("vide");
    await connecter(page, base, vide, vide);
    banc("expediteur", vide);
    await expect(page.getByRole("button", { name: /Nouveaux expéditeurs/ })).toBeVisible();
    await capturer("reception-vide");
    await page.context().clearCookies();

    // Réception remplie : le jeu de base du banc, puis un nouvel expéditeur.
    const remplie = banc("remplie");
    await connecter(page, base, remplie, remplie);
    banc("expediteur", remplie);
    await expect(page.locator("main [data-fil]").nth(5)).toBeVisible();
    await capturer("reception-remplie");

    // Menu ouvert.
    await page.getByRole("button", { name: "Menu" }).click();
    await page.getByRole("dialog").waitFor();
    await capturer("menu");
    await page.keyboard.press("Escape");

    // Nouveaux expéditeurs.
    await aller("/nouveaux-expediteurs");
    await page.getByRole("article").first().waitFor();
    await capturer("nouveaux-expediteurs");

    // Deux lignes sélectionnées au clavier.
    await aller("/reception");
    await page.locator("main [data-fil]").first().waitFor();
    for (const touche of ["j", "x", "j", "x"]) await page.keyboard.press(touche);
    await expect(page.getByText(/2 fils sélectionnés/)).toBeVisible();
    await capturer("deux-lignes");
    await page.keyboard.press("Escape");

    // Un fil déplié : la réponse dans un fil déjà lu, puis la lettre antérieure ouverte.
    await aller("/reception");
    await page.locator("main [data-fil]", { hasText: "Plan de montage" }).first().click();
    await page.getByRole("heading", { name: /Plan de montage/ }).waitFor();
    const repliee = page.locator("main article button[aria-expanded=false]").first();
    if (await repliee.count()) await repliee.click();
    await capturer("fil-deplie", { actions: await ordreDesActions(page) });

    // Rédaction avec une pièce.
    await aller("/ecrire");
    await page.getByLabel("À", { exact: true }).waitFor();
    await page.getByRole("textbox", { name: "Objet", exact: true }).fill("Plan du verger");
    await page.getByRole("textbox", { name: "Contenu du message" }).fill("Voici le plan, à relire avant jeudi.");
    await page.getByLabel("Choisir les fichiers à joindre").setInputFiles({
      name: "plan-du-verger.pdf",
      mimeType: "application/pdf",
      buffer: await readFile(join(racine, "bench/fixtures/recu.pdf")),
    });
    await expect(page.getByText("plan-du-verger.pdf")).toBeVisible();
    await capturer("redaction-piece");

    // Galerie des fichiers.
    await aller("/fichiers");
    await page.getByRole("heading", { level: 1 }).waitFor();
    await capturer("fichiers");

    // Archiver puis revenir : la liste revient au même rang, au même endroit de l’écran.
    await aller("/reception");
    const ligne = page.locator("main [data-fil]").nth(2);
    await ligne.waitFor();
    await ligne.scrollIntoViewIfNeeded();
    const avant = await reperer(ligne);
    await ligne.click();
    // Un fil d’une seule lettre archive « le message », un fil de plusieurs « le fil ».
    await page.getByRole("button", { name: /^Archiver le (fil|message)$/ }).click();
    const ancre = (await retrouvee(page, avant))
      ? []
      : ["la liste ne revient pas au rang du fil archivé"];
    await capturer("archiver-revenir", { ancre });

    await writeFile(join(dossier, `controles-${taille}.json`), `${JSON.stringify(controles, null, 2)}\n`);
    await contexte.close();
  });
}

// Le bilan lisible des trois formats, à côté des images.
test.afterAll(async () => {
  const colonnes = ["titres", "cibles", "debordements", "contrastes", "focus", "actions", "ancre"];
  const cellule = (liste) =>
    liste === undefined ? "—" : liste.length ? `${liste.length} : ${liste.join(" ; ")}` : "ok";
  const lignes = [
    "| Écran | Format | Titres | Cibles | Débordements | Contrastes | Focus | Actions | Ancre |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const format of FORMATS) {
    const taille = `${format.width}x${format.height}`;
    let controles;
    try {
      controles = JSON.parse(await readFile(join(dossier, `controles-${taille}.json`), "utf8"));
    } catch {
      continue;
    }
    for (const [ecran, c] of Object.entries(controles))
      lignes.push(`| ${ecran} | ${taille} | ${colonnes.map((k) => cellule(c[k])).join(" | ")} |`);
  }
  await writeFile(
    join(dossier, "controles.md"),
    `# Contrôles automatiques du ${jour}\n\n« ok » : aucun écart. « — » : contrôle sans objet pour cet écran.\n\n${lignes.join("\n")}\n`,
  );
});
