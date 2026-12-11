// Mesures communes du téléphone et des formats de recette, pour la sonde d’acceptation
// (`bench/telephone.mjs`) comme pour `make e2e` (`e2e/telephone.spec.mjs`).

/** Formats de recette en pixels CSS. */
export const FORMATS = [
  { width: 390, height: 844, tactile: true },
  { width: 768, height: 1024, tactile: true },
  { width: 1440, height: 900, tactile: false },
];

/** Zoom à 200 % : la fenêtre garde ses pixels physiques et perd la moitié de ses pixels CSS. */
export function zoomer(format, zoom) {
  return {
    width: Math.round(format.width / zoom),
    height: Math.round(format.height / zoom),
  };
}

/** Options d’un contexte du navigateur pour ce format et ce zoom. */
export function fenetre(format, zoom = 1) {
  return {
    viewport: zoomer(format, zoom),
    deviceScaleFactor: zoom,
    isMobile: format.tactile,
    hasTouch: format.tactile,
  };
}

/**
 * Ce qui déborde de côté : la page entière, une zone qui défile de côté ou un élément
 * qui sort de l’écran. Chaque entrée nomme l’élément en cause.
 */
export function debordements(page) {
  return page.evaluate(() => {
    const largeur = document.documentElement.clientWidth;
    const nom = (e) =>
      e.tagName.toLowerCase() +
      (typeof e.className === "string" && e.className
        ? `.${e.className.split(" ")[0]}`
        : "");
    const chemin = (el) => {
      const noms = [];
      for (let e = el; e && e !== document.body && noms.length < 4; e = e.parentElement)
        noms.unshift(nom(e));
      return noms.join(" > ");
    };
    const trouves = [];
    if (document.documentElement.scrollWidth > largeur + 1)
      trouves.push(`page ${document.documentElement.scrollWidth} > ${largeur}`);
    for (const el of document.querySelectorAll("body *")) {
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden" || el.closest("[hidden]"))
        continue;
      if (/auto|scroll/.test(style.overflowX) && el.scrollWidth > el.clientWidth + 1)
        trouves.push(`défile ${chemin(el)} ${el.scrollWidth} > ${el.clientWidth}`);
      const cadre = el.getBoundingClientRect();
      if (cadre.width > 0 && cadre.height > 0 && cadre.right > largeur + 1)
        trouves.push(`dépasse ${chemin(el)} jusqu’à ${Math.round(cadre.right)} > ${largeur}`);
    }
    return [...new Set(trouves)];
  });
}

/**
 * Commandes visibles de moins de 44 px de côté. Une case compte avec son libellé ; un
 * lien dans une phrase et un champ masqué aux yeux ne comptent pas.
 */
export function petitesCibles(page) {
  return page.evaluate(() => {
    const trouvees = [];
    const commandes = document.querySelectorAll(
      "button, a[href], summary, select, input:not([type=hidden]), [role=option]",
    );
    for (const commande of commandes) {
      const cible = commande.matches("input[type=checkbox], input[type=radio]")
        ? commande.closest("label") || commande
        : commande;
      const style = getComputedStyle(cible);
      if (style.display === "none" || style.visibility === "hidden" || cible.closest("[hidden]"))
        continue;
      if (cible.tagName === "A" && cible.closest("p")) continue;
      const cadre = cible.getBoundingClientRect();
      if (cadre.width <= 1 || cadre.height <= 1) continue;
      if (cadre.width < 43.5 || cadre.height < 43.5)
        trouvees.push(
          `${cible.tagName.toLowerCase()} « ${(cible.getAttribute("aria-label") || cible.textContent || "").trim().slice(0, 30)} » ${Math.round(cadre.width)} × ${Math.round(cadre.height)}`,
        );
    }
    return [...new Set(trouvees)];
  });
}

/** Fil, section, fils suivants dans la section et hauteur à l’écran d’une ligne de liste. */
export function reperer(ligne) {
  return ligne.evaluate((el) => {
    const section = el.closest("section");
    const rangees = [...section.querySelectorAll("[data-fil]")];
    return {
      id: el.dataset.fil,
      section: section.dataset.section,
      suivants: rangees.slice(rangees.indexOf(el) + 1).map((r) => r.dataset.fil),
      haut: el.getBoundingClientRect().top,
    };
  });
}

/**
 * La liste est revenue dans la même section, au même rang et au même endroit de
 * l’écran, focus compris : sur la ligne ouverte, ou sur celle qui a pris sa place
 * quand la lecture l’a fait passer dans « Déjà vus ».
 */
export async function retrouvee(page, avant) {
  return page
    .waitForFunction(
      (avant) => {
        const el = document.activeElement;
        if (!(el instanceof HTMLElement) || !el.dataset.fil) return false;
        const section = el.closest("section");
        if (section?.dataset.section !== avant.section) return false;
        const presents = new Set(
          [...section.querySelectorAll("[data-fil]")].map((r) => r.dataset.fil),
        );
        const attendu = [avant.id, ...avant.suivants].find((id) => presents.has(id));
        return (
          el.dataset.fil === attendu &&
          Math.abs(el.getBoundingClientRect().top - avant.haut) <= 2
        );
      },
      avant,
      { timeout: 8000 },
    )
    .then(
      () => true,
      () => false,
    );
}

/** La boîte de l’élément tient dans la fenêtre. */
async function dansLaFenetre(page, locator) {
  const cadre = await locator.boundingBox();
  const fenetre = page.viewportSize();
  return Boolean(
    cadre &&
      cadre.y >= 0 &&
      cadre.x >= 0 &&
      cadre.y + cadre.height <= fenetre.height + 1 &&
      cadre.x + cadre.width <= fenetre.width + 1,
  );
}

/**
 * Parcours au doigt sur un téléphone de 390 × 844, depuis une liste d’au moins trois
 * fils : le menu, l’objet du troisième fil, Répondre, le clavier, puis Retour et le
 * retour du navigateur. Chaque mesure vaut 1 quand le geste aboutit.
 */
export async function parcourirAuDoigt(page) {
  const mesures = {};
  const bouton = (nom) => page.getByRole("button", { name: nom, exact: true });
  const declencheur = bouton("Menu");
  const menu = page.getByRole("dialog", { name: "Menu" });
  await declencheur.tap();
  await menu.waitFor();
  // Le panneau glisse depuis le bas : sa position se lit une fois la glissade finie.
  await page.waitForTimeout(400);
  const cadre = await menu.boundingBox();
  const { width, height } = page.viewportSize();
  mesures.menu_bas = Number(
    Math.abs(cadre.y + cadre.height - height) <= 2 && cadre.width >= width - 1,
  );
  await menu.getByRole("link", { name: "Réception", exact: true }).tap();
  await menu.waitFor({ state: "hidden" });
  const titre = page.getByRole("heading", { name: "Réception", level: 1 });
  await titre.waitFor();
  mesures.reception = Number(new URL(page.url()).pathname === "/reception");

  // La liste défile jusqu’au troisième fil, que l’on touche par son objet.
  const ligne = page.locator("[data-fil]").nth(2);
  await ligne.waitFor();
  await ligne.evaluate((el) => {
    const zone = el.closest("main");
    zone.scrollTop = Math.max(0, el.offsetTop - zone.clientHeight / 3);
  });
  await page.waitForTimeout(150);
  const avant = await reperer(ligne);
  const objet = ligne.locator('[id^="objet-"]');
  const sujet = (await objet.textContent()).trim();
  await objet.tap();
  const entete = page.getByRole("heading", { name: sujet, level: 1 });
  await entete.waitFor();
  mesures.fil = Number(new URL(page.url()).pathname.startsWith(`/fil/`));

  await bouton("Répondre").tap();
  const reponse = page.locator("[data-reponse]");
  const envoyer = reponse.getByRole("button", { name: "Envoyer", exact: true });
  await envoyer.waitFor();
  mesures.editeur = Number(await dansLaFenetre(page, envoyer));

  // Le clavier virtuel réduit la fenêtre : Envoyer reste visible, les destinataires à portée.
  const corps = reponse.locator('[contenteditable="true"]');
  await corps.tap();
  await page.keyboard.type("Merci, à jeudi.");
  await page.setViewportSize({ width, height: 420 });
  await page.waitForTimeout(250);
  const envoiVisible = await dansLaFenetre(page, envoyer);
  const destinataires = reponse.locator("p").first();
  await destinataires.scrollIntoViewIfNeeded();
  await page.waitForTimeout(150);
  mesures.clavier = Number(
    envoiVisible &&
      (await dansLaFenetre(page, envoyer)) &&
      (await dansLaFenetre(page, destinataires)) &&
      !(await declencheur.isVisible()),
  );
  await page.setViewportSize({ width, height });

  // Retour, puis le retour du navigateur, ramènent la liste à sa section et à son rang.
  await page.getByRole("button", { name: /Retour/ }).tap();
  mesures.retour = Number(await retrouvee(page, avant));
  const ensuite = await reperer(ligne);
  const autre = (await objet.textContent()).trim();
  await objet.tap();
  await page.getByRole("heading", { name: autre, level: 1 }).waitFor();
  await page.goBack();
  mesures.historique = Number(await retrouvee(page, ensuite));
  return mesures;
}
