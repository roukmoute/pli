// Compatibilité de la carte « Tester l’isolation entre comptes et la compatibilité » : sur
// chaque moteur et chaque taille d’écran, deux comptes aux UID identiques passent les
// parcours de session, d’images distantes, de pièces, de liens profonds et de caches.
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { avatarBoites, connecter } from "../bench/navigateur.mjs";
import { verifierProtection } from "../bench/protection.mjs";
import { alice, racine, secret } from "./banc.mjs";
import { expect, fils, test } from "./instance.mjs";

test("les pixels espions restent bloqués après autorisation des images", async ({ instance, page }) => {
  expect(await verifierProtection(page, instance.base)).toEqual({
    bandeaux: 1, insignes: 1, services: 1, avant: 0, illustrations: 1, fuites: 0,
  });
});

// Deux boîtes jetables remplies dans le même ordre ; la première reçoit aussi une lettre piégée.
const banc = (...args) =>
  execFileSync("python3", ["-B", join(racine, "bench/isolation.py"), ...args], {
    cwd: racine,
    encoding: "utf8",
  }).trim();

/** Enregistrements de toutes les bases IndexedDB de la page qui contiennent ce mot. */
function traces(page, mot) {
  return page.evaluate(async (mot) => {
    const demande = (requete) =>
      new Promise((resoudre, rejeter) => {
        requete.onsuccess = () => resoudre(requete.result);
        requete.onerror = () => rejeter(requete.error);
      });
    let total = 0;
    for (const { name } of await indexedDB.databases()) {
      const base = await demande(indexedDB.open(name));
      for (const magasin of base.objectStoreNames) {
        const valeurs = await demande(base.transaction(magasin).objectStore(magasin).getAll());
        total += valeurs.filter((v) => JSON.stringify(v ?? "").includes(mot)).length;
      }
      base.close();
    }
    return total;
  }, mot);
}

test("L’avatar des boîtes filtre le courrier sans déplacer la liste", async ({
  page, instance, hasTouch,
}) => {
  const bob = "bob@recette.test";
  const ouvrir = (bouton) => hasTouch ? bouton.tap() : bouton.click();
  await connecter(page, instance.base, alice, secret);
  const entete = page.getByRole("banner");
  await expect(entete.getByRole("link", { name: alice, exact: true })).toBeVisible();
  const ajout = await page.request.post(instance.base + "/api/v1/accounts", {
    data: { address: bob, password: "bob-test" },
  });
  expect(ajout.ok()).toBe(true);
  await page.reload();
  const ensemble = avatarBoites(page, "Toutes les boîtes");
  const panneau = entete.getByRole("navigation", { name: "Afficher le courrier de…" });
  const choix = (nom) => panneau.getByRole("button", { name: nom, exact: true });
  const titre = page.getByRole("heading", { name: "Réception", level: 1 });
  await expect(titre).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const avant = await titre.boundingBox();
  await ouvrir(ensemble);
  await expect(choix("Toutes les boîtes")).toHaveAttribute("aria-current", "true");
  await expect(choix(bob)).toBeInViewport();
  const cadre = await panneau.boundingBox();
  expect(cadre.x).toBeGreaterThanOrEqual(0);
  expect(cadre.x + cadre.width).toBeLessThanOrEqual(page.viewportSize().width);
  expect((await titre.boundingBox()).y).toBe(avant.y);
  await page.keyboard.press("ArrowDown");
  await expect(choix("Toutes les boîtes")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(panneau).toBeHidden();
  await expect(ensemble).toBeFocused();
  await ouvrir(ensemble);
  if (hasTouch) await page.touchscreen.tap(4, 150);
  else await page.mouse.click(4, 150);
  await expect(panneau).toBeHidden();
  await ouvrir(ensemble);
  await ouvrir(choix(bob));
  await ouvrir(avatarBoites(page, bob));
  await expect(choix(bob)).toHaveAttribute("aria-current", "true");
  await ouvrir(choix("Toutes les boîtes"));
  await ouvrir(ensemble);
  await ouvrir(panneau.getByRole("link", { name: "Comptes et réglages" }));
  await expect(page.getByRole("heading", { name: "Comptes et réglages" })).toBeVisible();
  await expect(panneau).toBeHidden();
});

async function ouvrirFichiers(page, instance) {
  const adresse = execFileSync("python3", ["-B", join(racine, "bench/recues.py"), "--preparer"], {
    encoding: "utf8",
  }).trim();
  await connecter(page, instance.base, adresse, adresse);
  await page.getByRole("button", { name: "Menu", exact: true }).click();
  await page.getByRole("dialog", { name: "Menu" })
    .getByRole("link", { name: "Tous les fichiers" }).click();
}

test("Une copie PDF apparaît dans Tous les fichiers et s’ouvre depuis la confirmation", async ({
  page, instance,
}) => {
  await ouvrirFichiers(page, instance);
  const copies = page.getByRole("region", { name: "Mes fichiers", exact: true });
  const apercu = copies.getByRole("button", { name: "Aperçu recu.pdf" });
  await page.getByRole("button", { name: "Conserver une copie dans Mes fichiers : recu.pdf" }).click();
  await expect(apercu).toBeVisible();
  await page.getByRole("link", { name: "Copie conservée dans Mes fichiers : recu.pdf" }).click();
  await expect(copies.getByRole("button", { name: "Importer des fichiers" })).toBeVisible();
  const liste = copies.getByRole("list", { name: "Contenu du dossier" });
  await expect(liste).toBeVisible();
  // La grille de la galerie ne doit pas réduire les fichiers enregistrés à une colonne étroite.
  expect((await liste.boundingBox()).width).toBeCloseTo((await copies.boundingBox()).width, 0);
  for (const zone of ["html", "main"]) {
    expect(await page.locator(zone).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
  await apercu.click();
  const lecteur = page.getByRole("dialog", { name: "recu.pdf" });
  await expect(lecteur.getByTitle("Aperçu de recu.pdf")).toHaveAttribute("src", /^blob:/);
  await lecteur.getByRole("button", { name: "Fermer l’aperçu" }).click();
  await expect(lecteur).toHaveCount(0);
});

test("Dans Fichiers, un clic sur l’image garde l’aperçu ouvert, le fond ou Échap le ferme", async ({
  page, instance, hasTouch,
}) => {
  await ouvrirFichiers(page, instance);
  const ouvrir = page.getByRole("button", { name: "Aperçu timbre.png" });
  const lecteur = page.getByRole("dialog", { name: "timbre.png" });
  const croix = lecteur.getByRole("button", { name: "Fermer l’aperçu" });
  await ouvrir.click();
  await expect(croix).toBeVisible();
  const image = lecteur.frameLocator("iframe").locator("img");
  if (hasTouch) await image.tap();
  else await image.click();
  await expect(lecteur).toBeVisible();
  const { y, height } = await lecteur.boundingBox();
  if (hasTouch) await page.touchscreen.tap(5, y + height / 2);
  else await page.mouse.click(5, y + height / 2);
  await expect(lecteur).toHaveCount(0);
  await ouvrir.click();
  await expect(croix).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(lecteur).toHaveCount(0);
  await expect(ouvrir).toBeVisible();
});

test("Le bouton d’un mail ouvre le site dans un onglet indépendant et laisse le fil intact", async ({
  page,
  context,
  instance,
}) => {
  const { premier } = JSON.parse(banc("boites"));
  banc("piege", premier.adresse, premier.mot);
  const site = "https://lien.tiers.test/article";
  await context.route(site, (route) =>
    route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: "<script>document.title = window.opener === null ? 'Indépendant' : 'Lié'</script>",
    }),
  );
  await connecter(page, instance.base, premier.adresse, premier.adresse);
  await page.locator("main [data-fil]").filter({ hasText: "Lettre piégée" }).click();
  const lien = page.frameLocator("iframe[srcdoc]").getByRole("link", { name: "Voir sur le site" });
  await expect(lien).toBeVisible();
  const fil = page.url();
  const [onglet, requete] = await Promise.all([
    context.waitForEvent("page", { timeout: 10000 }),
    context.waitForEvent("request", { predicate: (r) => r.url() === site, timeout: 10000 }),
    lien.click(),
  ]);
  expect(requete.headers().referer).toBeUndefined();
  await expect(onglet).toHaveURL(site);
  await expect(onglet).toHaveTitle("Indépendant");
  await onglet.close();
  await expect(page).toHaveURL(fil);
  await expect(lien).toBeVisible();
});

test("Deux comptes aux UID identiques passent session, images, pièces, liens profonds et caches", async ({
  page,
  request,
  instance,
}) => {
  const { base, direct } = instance;
  const { premier, second } = JSON.parse(banc("boites"));
  banc("piege", premier.adresse, premier.mot);
  const aller = (chemin) => page.goto(new URL(chemin, base).href);
  const lienDuFil = (id) => `/fil/${encodeURIComponent(id)}`;
  const requetes = [];
  page.context().on("request", (r) => requetes.push(new URL(r.url())));
  const tierces = () =>
    requetes.filter((u) => /^https?:$/.test(u.protocol) && u.origin !== base).map((u) => u.href);

  // Le premier compte, sur un appareil de confiance : son cache garde ce qu’il lit.
  await connecter(page, base, premier.adresse, premier.adresse, true);
  const siens = await fils(page.request, base, 3);
  const fil = (debut) => siens.find((f) => f.objet.startsWith(debut)).id;

  // Lien profond vers la lettre piégée : ses images restent bloquées, rien ne part ailleurs.
  await aller(lienDuFil(fil("Lettre piégée")));
  await expect(page.getByRole("heading", { name: `Lettre piégée ${premier.mot}` })).toBeVisible();
  await page.getByRole("button", { name: "Afficher les images distantes de ce message" }).waitFor();
  await page.waitForTimeout(1500);
  expect(tierces()).toEqual([]);

  // La pièce de l’acte se télécharge à l’identique.
  await aller(lienDuFil(fil("Acte ")));
  const [telechargement] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Télécharger acte.bin" }).click(),
  ]);
  expect(telechargement.suggestedFilename()).toBe("acte.bin");
  expect(await readFile(await telechargement.path(), "utf8")).toBe(
    `Acte ${premier.mot}\n`.repeat(64),
  );

  // Un lien profond vers un fil du second compte ne montre rien de lui.
  const ouverture = await request.post(new URL("/api/v1/session", base).href, {
    data: { address: second.adresse, password: second.adresse },
  });
  expect(ouverture.ok()).toBe(true);
  const autres = await fils(request, base, 2);
  await aller(lienDuFil(autres.find((f) => f.objet.startsWith("Acte ")).id));
  await expect(page.getByText("Ce fil est indisponible.")).toBeVisible();
  await expect(page.getByText(second.mot)).toHaveCount(0);

  // L’appareil de confiance garde le premier compte ; la déconnexion l’efface et ferme la
  // session côté serveur.
  expect(await traces(page, premier.mot)).toBeGreaterThan(0);
  const cookie = (await page.context().cookies())
    .map((c) => `${c.name}=${c.value}`)
    .join("; ");
  await aller("/reception");
  await page.locator('header a[href="/compte"]').filter({ hasText: premier.adresse }).click();
  await page.getByRole("button", { name: "Se déconnecter" }).click();
  await page.getByRole("heading", { name: "Connexion" }).waitFor();
  expect(await traces(page, premier.mot)).toBe(0);
  const ancienne = await fetch(new URL("/api/v1/session", direct).href, { headers: { cookie } });
  expect(ancienne.status).toBe(401);

  // Le second compte, sur le même navigateur, ne voit que ses lettres.
  await connecter(page, base, second.adresse, second.adresse, true);
  await expect(page.locator("main")).not.toContainText(premier.mot);
  expect(await traces(page, premier.mot)).toBe(0);
  expect(tierces()).toEqual([]);
});

test("Une sélection dans le cadre sans script peut devenir un clip", async ({
  page, instance, hasTouch,
}) => {
  const adresse = execFileSync("python3", ["-B", join(racine, "bench/barre-lettre.py")], {
    encoding: "utf8",
  }).trim();
  await connecter(page, instance.base, adresse, adresse);
  await page.locator("main [data-fil]", { hasText: "Fête des voisins" }).click();
  const cadre = page.locator("main iframe");
  await expect(cadre).toHaveAttribute("sandbox", "allow-same-origin");
  const corps = cadre.contentFrame().locator("body");
  await expect(corps).toContainText("Programme");
  await corps.dblclick({ position: { x: 40, y: 12 } });
  const bouton = (name) => page.getByRole("button", { name, exact: true });
  const garder = bouton("Enregistrer le clip");
  await expect(garder).toBeInViewport({ ratio: 0.99 });
  if (hasTouch) await garder.tap();
  else await garder.click();
  await expect(page.getByText("Clip enregistré.")).toBeVisible();
  await bouton("Menu").click();
  await page.getByRole("link", { name: "Clips", exact: true }).click();
  await expect(page.locator("main mark")).toHaveText("Programme");
  await page.locator("main mark").click();
  await expect(corps).toContainText("Programme");
  await bouton("Retour · Clips").click();
  await bouton("Supprimer le clip").click();
  await expect(page.getByText("Clip supprimé. Le mail est conservé.")).toBeVisible();
  await expect(page.locator("main mark")).toHaveCount(0);
});
