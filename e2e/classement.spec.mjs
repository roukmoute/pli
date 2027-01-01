// Parcours de classement de bout en bout. Chaque test a son service neuf et sa boîte
// jetable, remplie du jeu de base du banc avant toute connexion. Chaque déplacement se
// vérifie dans le dossier IMAP réel, que lit un second client hors de Pli
// (e2e/second_appareil.py), qui sait aussi agir comme un second appareil.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { connecter } from "../bench/navigateur.mjs";
import { expect, test } from "./instance.mjs";

test.use({ ignoreHTTPSErrors: true });
test.describe.configure({ timeout: 240_000 });

const script = fileURLToPath(new URL("./second_appareil.py", import.meta.url));
const appareil = (...args) =>
  execFileSync("python3", ["-B", script, ...args], { encoding: "utf8" }).trim();
/** Une boîte jetable du jeu de base, avec Atelier, Archives, Corbeille et Indésirables. */
const boite = () => appareil("boite");
/** Les objets des lettres de chaque dossier, lus dans la messagerie. */
const etat = (adresse) => JSON.parse(appareil("etat", adresse));
const dossier = (adresse, nom) => etat(adresse)[nom] ?? [];

/** Rend la première valeur vraie de `constat`, relu toutes les 100 ms. */
async function attendre(constat, message) {
  for (let essai = 0; essai < 300; essai += 1) {
    const valeur = await constat();
    if (valeur) return valeur;
    await new Promise((fin) => setTimeout(fin, 100));
  }
  throw new Error(message);
}

function gestes(page, base) {
  const ligne = (objet) => page.locator("main [data-fil]", { hasText: objet });
  const coche = (objet) =>
    page.getByRole("checkbox", { name: `Sélectionner ${objet}`, exact: true });
  const commande = (nom) => page.getByRole("button", { name: nom, exact: true });
  const api = (chemin) => new URL(`/api/v1/${chemin}`, base).href;
  return {
    ligne,
    coche,
    commande,
    async lire(chemin) {
      const reponse = await page.request.get(api(chemin));
      expect(reponse.ok(), chemin).toBe(true);
      return reponse.json();
    },
    // La messagerie a confirmé quand plus rien n’est en attente ni refusé.
    async conclusion() {
      await page.waitForFunction(
        () =>
          !document.querySelector("[role=alert]") &&
          !document.querySelector("main")?.textContent.includes("en attente"),
      );
    },
    async ouvrir(destination) {
      await commande("Menu").click();
      await page
        .getByRole("dialog")
        .getByRole("link", { name: destination, exact: true })
        .click();
      await expect(
        page.getByRole("heading", { name: destination, exact: true, level: 1 }),
      ).toBeVisible();
    },
    // « Plus » déplie les commandes de la sélection, puis le dialogue choisit le dossier.
    async ranger(objet, action, nom) {
      await coche(objet).check();
      await commande("Plus").click();
      await commande(action).click();
      const choix = page.getByRole("dialog", { name: `${action} 1 fil` });
      await choix.getByRole("button", { name: nom, exact: true }).click();
      await expect(choix).toHaveCount(0);
    },
  };
}

async function entrer(page, instance) {
  const adresse = boite();
  // Chromium abandonne une navigation quand les interfaces réseau de la machine changent :
  // un conteneur qui démarre suffit. La connexion repart alors, deux fois au plus.
  page.setDefaultNavigationTimeout(30_000);
  for (let essai = 0; ; essai += 1) {
    try {
      await connecter(page, instance.base, adresse, adresse);
      break;
    } catch (erreur) {
      const coupure = /ERR_NETWORK_CHANGED|chrome-error:\/\/chromewebdata|page\.goto: Timeout/.test(
        String(erreur),
      );
      if (essai === 2 || !coupure) throw erreur;
    }
  }
  const g = gestes(page, instance.base);
  await expect(g.ligne("Arrivée du premier lot")).toBeVisible({ timeout: 30_000 });
  return { adresse, g };
}

test("retrouve les fils lus dans Déjà vus et ne propose pas les archives du fournisseur", async ({ page, instance }) => {
  const { adresse, g } = await entrer(page, instance);
  await g.ligne("Premier contact").click();
  await expect(
    page.getByRole("heading", { name: "Premier contact", exact: true, level: 1 }),
  ).toBeVisible();
  await page.getByRole("button", { name: /Retour/ }).click();
  await expect(g.ligne("Premier contact")).toBeVisible();
  const avant = (await g.lire("views/reception")).compteurs.reception;
  await g.coche("Arrivée du premier lot").check();
  await g.coche("Arrivée du second lot").check();
  const actions = page.getByRole("toolbar", { name: "Actions sur la sélection" });
  await expect(actions.getByRole("button", { name: /Archiv/ })).toHaveCount(0);
  await page.keyboard.press("e");
  await expect(g.coche("Arrivée du premier lot")).toBeChecked();
  await g.commande("Plus").click();
  await expect(actions.getByRole("button", { name: /Archiv/ })).toHaveCount(0);
  await g.commande("Déplacer").click();
  const choix = page.getByRole("dialog");
  await expect(choix.getByRole("button", { name: "Atelier" })).toBeVisible();
  await expect(choix.getByRole("button", { name: "Archives" })).toHaveCount(0);
  await choix.getByRole("button", { name: "Annuler" }).click();
  await g.commande("Marquer comme lu").click();
  await g.conclusion();
  for (const sujet of ["Premier contact", "Arrivée du premier lot", "Arrivée du second lot"]) {
    await expect(page.locator('[data-section="deja_vus"] [data-fil]', { hasText: sujet })).toBeVisible();
    expect(dossier(adresse, "INBOX")).toContain(sujet);
  }
  expect(dossier(adresse, "Archives")).toEqual([]);
  expect((await g.lire("views/reception")).compteurs.reception).toBe(avant);
  await g.commande("Menu").click();
  await expect(page.getByRole("dialog", { name: "Menu" })).not.toContainText("Archives");
});

test("déplace, copie, jette, restaure puis vide la corbeille", async ({ page, instance }) => {
  const { adresse, g } = await entrer(page, instance);
  await g.ranger("Le jardin en images", "Déplacer", "Atelier");
  await expect(g.ligne("Le jardin en images")).toHaveCount(0);
  await g.conclusion();
  await expect.poll(() => dossier(adresse, "Atelier")).toEqual(["Le jardin en images"]);
  expect(dossier(adresse, "INBOX")).not.toContain("Le jardin en images");

  await g.ranger("Été à 京都", "Copier", "Atelier");
  await g.conclusion();
  await expect
    .poll(() => dossier(adresse, "Atelier"))
    .toEqual(["Le jardin en images", "Été à 京都"]);
  expect(dossier(adresse, "INBOX")).toContain("Été à 京都");
  // Copié, le fil reste dans la liste, et dans la sélection.
  await expect(g.ligne("Été à 京都")).toBeVisible();
  await expect(g.coche("Été à 京都")).toBeChecked();
  await g.coche("Été à 京都").uncheck();

  await g.coche("Premier contact").check();
  await g.commande("Supprimer la sélection").click();
  await expect(g.ligne("Premier contact")).toHaveCount(0);
  await g.conclusion();
  await expect.poll(() => dossier(adresse, "Corbeille")).toEqual(["Premier contact"]);

  await g.ouvrir("Corbeille");
  await g.coche("Premier contact").check();
  await g.commande("Restaurer la sélection").click();
  await expect(g.ligne("Premier contact")).toHaveCount(0);
  await g.conclusion();
  await expect.poll(() => dossier(adresse, "Corbeille")).toEqual([]);
  expect(dossier(adresse, "INBOX")).toContain("Premier contact");

  await g.ouvrir("Réception");
  await g.coche("Arrivée du premier lot").check();
  await g.commande("Supprimer la sélection").click();
  await expect(g.ligne("Arrivée du premier lot")).toHaveCount(0);
  await g.conclusion();
  await g.ouvrir("Corbeille");
  await expect(g.ligne("Arrivée du premier lot")).toBeVisible();
  await g.commande("Vider le dossier").click();
  const confirmation = page.getByRole("dialog", { name: "Vider le dossier" });
  await expect(
    confirmation.getByText("1 fil sera supprimé définitivement du dossier Corbeille."),
  ).toBeVisible();
  await confirmation.getByRole("button", { name: "Vider le dossier", exact: true }).click();
  await expect(g.ligne("Arrivée du premier lot")).toHaveCount(0);
  await g.conclusion();
  await expect.poll(() => dossier(adresse, "Corbeille")).toEqual([]);
  expect(dossier(adresse, "INBOX")).not.toContain("Arrivée du premier lot");
});

test("crée et renomme un sous-dossier, y range un fil, puis passe par les Indésirables", async ({
  page,
  instance,
}) => {
  const { adresse, g } = await entrer(page, instance);
  const menu = page.getByRole("dialog", { name: "Menu" });
  const gestion = page.getByRole("dialog", { name: "Gérer les dossiers" });
  const geree = (nom) => gestion.getByRole("button", { name: nom, exact: true });
  await g.commande("Menu").click();
  await menu.getByRole("button", { name: "Gérer les dossiers" }).click();
  await gestion.getByLabel("Nom du nouveau dossier").fill("Devis");
  await gestion.getByLabel("Ranger dans").selectOption({ label: "Atelier" });
  await geree("Créer le dossier").click();
  await geree("Renommer Atelier.Devis").click();
  await gestion.getByLabel("Nouveau nom de Atelier.Devis").fill("Projets");
  await geree("Enregistrer").click();
  await expect(geree("Renommer Atelier.Projets")).toBeVisible();
  await geree("Fermer").click();
  await menu.getByRole("button", { name: "Fermer le menu" }).click();
  await expect.poll(() => Object.keys(etat(adresse))).toContain("Atelier.Projets");
  expect(Object.keys(etat(adresse))).not.toContain("Atelier.Devis");

  await g.ranger("Arrivée du second lot", "Déplacer", "Atelier.Projets");
  await expect(g.ligne("Arrivée du second lot")).toHaveCount(0);
  await g.conclusion();
  await expect
    .poll(() => dossier(adresse, "Atelier.Projets"))
    .toEqual(["Arrivée du second lot"]);

  // Le fil montre l’objet de sa dernière lettre.
  await g.coche("Re: Plan de montage").check();
  await g.commande("Plus").click();
  await g.commande("Déplacer vers Indésirables").click();
  await expect(g.ligne("Plan de montage")).toHaveCount(0);
  await g.conclusion();
  await expect
    .poll(() => dossier(adresse, "Indésirables"))
    .toEqual(["Plan de montage", "Re: Plan de montage"]);

  await g.ouvrir("Indésirables");
  await g.coche("Re: Plan de montage").check();
  await g.commande("Sortir des Indésirables").click();
  await expect(g.ligne("Plan de montage")).toHaveCount(0);
  await g.conclusion();
  await expect.poll(() => dossier(adresse, "Indésirables")).toEqual([]);
  expect(dossier(adresse, "INBOX")).toEqual(
    expect.arrayContaining(["Plan de montage", "Re: Plan de montage"]),
  );
  await g.ouvrir("Réception");
  await expect(g.ligne("Plan de montage")).toBeVisible();
});

test("classe un reçu en Réception sans changer la règle de son expéditeur", async ({
  page,
  instance,
}) => {
  const { adresse, g } = await entrer(page, instance);
  const caisse = `caisse-${Date.now()}@recette.test`;
  appareil("livrer", adresse, caisse, "Reçu 1");
  // Nouvel expéditeur : le tri le reçoit, puis l’accepte vers les Justificatifs.
  const entree = await attendre(
    async () =>
      (await g.lire("screener?details=true")).expediteurs.find((e) => e.adresse === caisse),
    `Le tri n’a pas reçu ${caisse}.`,
  );
  const decision = await page.request.post(new URL("/api/v1/screener/decisions", instance.base).href, {
    data: {
      adresse: caisse,
      decision: "accepte",
      destination: "justificatifs",
      revision_attendue: entree.revision,
    },
  });
  expect(decision.ok()).toBe(true);
  const objets = async (liste) => {
    const vue = await g.lire(`views/${liste}`);
    return [...vue.nouveaux, ...vue.deja_vus].map((f) => f.objet);
  };
  await expect.poll(() => objets("justificatifs")).toContain("Reçu 1");

  await g.ouvrir("Justificatifs");
  const rangee = page.locator("main li", {
    has: page.locator("[data-fil]", { hasText: "Reçu 1" }),
  });
  await rangee.getByRole("button", { name: "Classer en Réception", exact: true }).click();
  await expect(g.ligne("Reçu 1")).toHaveCount(0);
  const annonce = page.getByRole("complementary").filter({ hasText: "1 fil classé en Réception." });
  await expect(annonce).toBeVisible();
  // Comme chez HEY, l’annonce paraît en bulle, en haut, sous la barre, et non en bas.
  const barre = await page.locator("header").first().boundingBox();
  const bulle = await annonce.boundingBox();
  expect(bulle.y).toBeGreaterThanOrEqual(barre.y + barre.height);
  expect(bulle.y + bulle.height).toBeLessThan(page.viewportSize().height / 3);
  await expect.poll(() => objets("reception")).toContain("Reçu 1");

  // Le reçu suivant suit toujours la règle : il arrive aux Justificatifs.
  appareil("livrer", adresse, caisse, "Reçu 2");
  await expect.poll(() => objets("justificatifs")).toContain("Reçu 2");
  expect(await objets("justificatifs")).not.toContain("Reçu 1");
  const regle = await g.lire(`screener/decisions?adresse=${encodeURIComponent(caisse)}`);
  expect(regle.destination).toBe("justificatifs");
  // Une destination ne déplace aucune lettre dans la messagerie.
  expect(dossier(adresse, "INBOX")).toEqual(expect.arrayContaining(["Reçu 1", "Reçu 2"]));
});

test("range deux fils pour plus tard et un de côté, puis en retire un d’un second onglet", async ({
  page,
  instance,
}) => {
  const { adresse, g } = await entrer(page, instance);
  const tard = "Répondre plus tard";
  const compte = (onglet, nom, nombre) =>
    nom === tard
      ? onglet.getByRole("button", { name: `${nom} ${nombre}`, exact: true })
      : onglet.locator("details > summary").filter({ hasText: new RegExp(`^${nom}\\s+${nombre}$`) });
  async function marquer(objet, nom) {
    await page.getByRole("button", { name: new RegExp(objet) }).click();
    await expect(page.getByRole("heading", { name: objet, exact: true, level: 1 })).toBeVisible();
    await page.getByRole("button", { name: nom, exact: true }).click();
    await expect(page.getByRole("button", { name: nom, exact: true, pressed: true })).toBeVisible();
    await page.getByRole("button", { name: /Retour/ }).click();
    await expect(page.getByRole("heading", { name: "Réception", exact: true })).toBeVisible();
  }
  await marquer("Premier contact", tard);
  await marquer("Arrivée du premier lot", tard);
  await marquer("Arrivée du second lot", "Mettre de côté");
  await expect(compte(page, tard, 2)).toBeVisible();
  await expect(g.ligne("Premier contact")).toHaveCount(0);
  await expect(g.ligne("Arrivée du premier lot")).toHaveCount(0);
  await expect(g.ligne("Arrivée du second lot")).toBeVisible();
  await expect(compte(page, "De côté", 1)).toBeVisible();

  const autre = await page.context().newPage();
  await autre.goto(new URL("/reception", instance.base).href);
  await autre.getByRole("button", { name: "Menu", exact: true }).click();
  await autre.getByRole("dialog").getByRole("link", { name: tard, exact: true }).click();
  await expect(autre.getByRole("heading", { name: tard, exact: true, level: 1 })).toBeVisible();
  await autre.getByRole("button", { name: /Premier contact/ }).click();
  await expect(autre.getByRole("heading", { name: "Premier contact", exact: true, level: 1 })).toBeVisible();
  await autre.getByRole("button", { name: tard, pressed: true, exact: true }).click();
  await expect(autre.getByRole("button", { name: tard, pressed: false, exact: true })).toBeVisible();
  // Le premier onglet suit le retrait sans recharger.
  await expect(compte(page, tard, 1)).toBeVisible();
  await expect(g.ligne("Premier contact")).toBeVisible();
  await expect(compte(page, "De côté", 1)).toBeVisible();
  await autre.close();
  // Les piles restent dans Pli : la messagerie garde les trois lettres en INBOX.
  expect(dossier(adresse, "INBOX")).toEqual(
    expect.arrayContaining(["Premier contact", "Arrivée du premier lot", "Arrivée du second lot"]),
  );
});

test("montre le déplacement fait par un second appareil", async ({ page, instance }) => {
  const { adresse, g } = await entrer(page, instance);
  appareil("deplacer", adresse, "Arrivée du premier lot", "Atelier");
  expect(dossier(adresse, "Atelier")).toEqual(["Arrivée du premier lot"]);
  await expect(g.ligne("Arrivée du premier lot")).toHaveCount(0, { timeout: 60_000 });
  await g.ouvrir("Atelier");
  await expect(g.ligne("Arrivée du premier lot")).toBeVisible({ timeout: 30_000 });
});
