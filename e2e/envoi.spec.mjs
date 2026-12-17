// Rédaction et envoi de bout en bout. Chaque test a son service neuf et ses boîtes
// jetables ; chaque vérification lit l’état réel du banc : la boîte du destinataire, le
// dossier Envoyés et le dossier Brouillons de l’auteur (e2e/envoi_banc.py). Les refus
// passent par le relais SMTP scriptable du banc (bench/relais_smtp.py), branché sur le
// profil de test du service.
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { connecter, executable } from "../bench/navigateur.mjs";
import { lettrePartie } from "../bench/redaction-commune.mjs";
import { expect, test } from "./instance.mjs";

test.use({ ignoreHTTPSErrors: true });
test.describe.configure({ timeout: 240_000 });

const chemin = (nom) => fileURLToPath(new URL(nom, import.meta.url));
const banc = (...args) =>
  execFileSync("python3", ["-B", chemin("./envoi_banc.py"), ...args], {
    encoding: "utf8",
  }).trim();
const preparer = () => JSON.parse(banc("preparer"));
const exemplaires = (adresse, dossier, objet) =>
  JSON.parse(banc("exemplaires", adresse, dossier, objet));
const REPONSE = "Re: Plan de visite";
const PIECE = {
  name: "plan.txt",
  mimeType: "text/plain",
  buffer: Buffer.from("Voici le plan.\n"),
};

/** Entre dans la boîte ; une navigation coupée par la machine repart deux fois au plus. */
async function entrer(page, base, adresse, confiance = false) {
  page.setDefaultNavigationTimeout(30_000);
  for (let essai = 0; ; essai += 1) {
    try {
      await connecter(page, base, adresse, adresse, confiance);
      return;
    } catch (erreur) {
      const coupure = /ERR_NETWORK_CHANGED|chrome-error:\/\/chromewebdata|page\.goto: Timeout/.test(
        String(erreur),
      );
      if (essai === 2 || !coupure) throw erreur;
    }
  }
}

// La rédaction rend la page d’origine dès l’envoi : une lettre refusée s’y signale, et
// « Ouvrir » en montre le détail.
async function rouvrirLettreARevoir(page) {
  const suivi = page.locator("[data-suivi-envoi]");
  await expect(suivi).toContainText("L’envoi demande votre attention.");
  // L’encart paraît en bulle, en haut de l’écran, sous la barre.
  const barre = await page.locator("header").first().boundingBox();
  const bulle = await suivi.boundingBox();
  expect(bulle.y).toBeGreaterThanOrEqual(barre.y + barre.height);
  expect(bulle.y + bulle.height).toBeLessThan(page.viewportSize().height / 3);
  await suivi.getByRole("button", { name: "Ouvrir", exact: true }).click();
}

function gestes(page) {
  const bouton = (nom) => page.getByRole("button", { name: nom, exact: true });
  const champ = (nom) => page.getByLabel(nom, { exact: true });
  return {
    bouton,
    champ,
    corps: page.getByRole("textbox", { name: "Contenu du message" }),
    async ajouter(destinataire, nom = "À") {
      await champ(nom).fill(destinataire);
      await champ(nom).press("Enter");
      await expect(bouton(`Corriger ${destinataire}`)).toBeVisible();
    },
    // Rend le reçu de l’envoi : son identifiant et la réponse HTTP de la soumission.
    async envoyer(geste = () => bouton("Envoyer").click()) {
      const [poste] = await Promise.all([
        page.waitForResponse(
          (r) => r.request().method() === "POST" && r.url().endsWith("/send"),
        ),
        geste(),
      ]);
      expect(poste.status()).toBe(202);
      return (await poste.json()).id;
    },
    async etat(recu) {
      const url = new URL(`/api/v1/sends/${recu}`, page.url()).href;
      return (await (await page.request.get(url)).json()).etat;
    },
    async ecrire(destinataires, objet) {
      await page.getByRole("link", { name: "Écrire", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Écrire", level: 1 })).toBeVisible();
      for (const destinataire of destinataires) await this.ajouter(destinataire);
      await page.getByRole("textbox", { name: "Objet", exact: true }).fill(objet);
      await this.corps.fill(`Contenu : ${objet}.`);
    },
  };
}

/** Le relais SMTP piégé du banc, sur lequel passe désormais la soumission du profil. */
async function pieger(page, instance) {
  const relais = spawn("python3", ["-B", fileURLToPath(new URL("../bench/relais_smtp.py", import.meta.url))], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const [port] = await once(createInterface({ input: relais.stdout }), "line");
  const serveurs = `${instance.direct}/api/admin/v1/servers`;
  const autorisation = { Authorization: `Bearer ${instance.jeton}` };
  const catalogue = await (await page.request.get(serveurs, { headers: autorisation })).json();
  const { id, ...profil } = catalogue.servers.find((s) => s.active);
  const bascule = await page.request.put(`${serveurs}/${id}`, {
    headers: autorisation,
    data: {
      profile: { ...profil, smtp: { ...profil.smtp, port: Number(port) } },
      credentials: { username: "alice@recette.test", password: "alice-test" },
    },
  });
  expect(bascule.status(), await bascule.text()).toBe(200);
  return relais;
}

test("répond à tous avec une pièce, retrouve le brouillon après la fermeture du navigateur, puis l’envoie", async ({
  instance,
}) => {
  const boites = preparer();
  const profil = await mkdtemp(join(process.env.TMPDIR ?? tmpdir(), "pli-profil-"));
  const ouvrir = () =>
    chromium.launchPersistentContext(profil, {
      executablePath: executable(),
      headless: true,
      ignoreHTTPSErrors: true,
      viewport: { width: 1440, height: 900 },
    });
  let contexte = await ouvrir();
  try {
    let page = contexte.pages()[0] ?? (await contexte.newPage());
    await entrer(page, instance.base, boites.auteur, true);
    let g = gestes(page);
    await page.locator("main [data-fil]", { hasText: "Plan de visite" }).click();
    // Sous la lettre, Répondre à tous est dans le menu Plus.
    await g.bouton("Plus").click();
    await g.bouton("Répondre à tous").click();
    await g.corps.fill("Voici notre réponse.");
    await g.bouton("Agrandir").click();
    await expect(g.bouton(`Corriger ${boites.correspondant}`)).toBeVisible();
    await expect(g.bouton(`Corriger ${boites.copie}`)).toBeVisible();
    const [piece] = await Promise.all([
      page.waitForResponse(
        (r) => r.request().method() === "POST" && r.url().endsWith("/attachments"),
      ),
      page.locator('input[type="file"]').setInputFiles(PIECE),
    ]);
    expect((await piece.json()).etat).toBe("complete");
    // Le brouillon est enregistré, sur l’appareil comme sur le serveur, avec sa pièce.
    await expect
      .poll(async () => {
        const url = new URL("/api/v1/drafts", page.url()).href;
        const liste = await (await page.request.get(url)).json();
        return liste.brouillons.filter((b) => b.objet === REPONSE).length;
      })
      .toBe(1);
    await contexte.close();

    // Le navigateur rouvert retrouve la session de l’appareil de confiance et le brouillon.
    contexte = await ouvrir();
    page = contexte.pages()[0] ?? (await contexte.newPage());
    g = gestes(page);
    await page.goto(new URL("/brouillons", instance.base).href);
    await page.getByRole("list", { name: "Brouillons", exact: true }).getByText(REPONSE).click();
    await expect(g.corps).toContainText("Voici notre réponse.");
    await expect(page.locator("form").getByText(/^De /)).toContainText(boites.auteur);
    await expect(g.bouton(`Corriger ${boites.correspondant}`)).toBeVisible();
    await expect(g.bouton(`Corriger ${boites.copie}`)).toBeVisible();
    await expect(page.getByText("plan.txt")).toBeVisible();
    const recu = await g.envoyer();
    await expect(lettrePartie(page)).toBeVisible();
    await expect.poll(() => g.etat(recu), { timeout: 60_000 }).toBe("classe");

    // Le banc : une lettre chez chaque destinataire, rattachée au fil, avec la même pièce.
    const [lettre] = await expect
      .poll(() => exemplaires(boites.correspondant, "INBOX", REPONSE))
      .toHaveLength(1)
      .then(() => exemplaires(boites.correspondant, "INBOX", REPONSE));
    expect(lettre.parent).toBe(boites.message_id);
    expect(lettre.references).toContain(boites.message_id);
    expect(lettre.pieces).toEqual(["plan.txt"]);
    expect(exemplaires(boites.copie, "INBOX", REPONSE)).toHaveLength(1);
    await expect.poll(() => exemplaires(boites.auteur, "Gesendet", REPONSE)).toHaveLength(1);
    await expect.poll(() => exemplaires(boites.auteur, "Brouillons", REPONSE)).toHaveLength(0);
  } finally {
    await contexte.close().catch(() => {});
    await rm(profil, { recursive: true, force: true });
  }
});

test("ne soumet qu’une fois un double clic sur Envoyer", async ({ page, instance }) => {
  const boites = preparer();
  await entrer(page, instance.base, boites.auteur);
  const g = gestes(page);
  let soumissions = 0;
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().endsWith("/send")) soumissions += 1;
  });
  await g.ecrire([boites.correspondant], "Double clic");
  const recu = await g.envoyer(() =>
    g.bouton("Envoyer").evaluate((b) => {
      b.click();
      b.click();
    }),
  );
  await expect(lettrePartie(page)).toBeVisible();
  await expect.poll(() => g.etat(recu), { timeout: 60_000 }).toBe("classe");
  expect(soumissions).toBe(1);
  await expect.poll(() => exemplaires(boites.correspondant, "INBOX", "Double clic")).toHaveLength(1);
  expect(exemplaires(boites.auteur, "Gesendet", "Double clic")).toHaveLength(1);
});

test("garde le brouillon quand le serveur refuse chaque destinataire", async ({ page, instance }) => {
  const boites = preparer();
  const relais = await pieger(page, instance);
  try {
    await entrer(page, instance.base, boites.auteur);
    const g = gestes(page);
    const refuse = `refuse-${boites.jeton}@recette.test`;
    await g.ecrire([refuse], "Refusée");
    const recu = await g.envoyer();
    await rouvrirLettreARevoir(page);
    await expect(
      page.getByText(
        "Le serveur d’envoi a refusé les destinataires. Le brouillon est conservé.",
      ),
    ).toBeVisible();
    expect(await g.etat(recu)).toBe("refuse");
    const reponses = page
      .getByRole("list", { name: "Réponse du serveur à chaque destinataire" })
      .getByRole("listitem");
    await expect(reponses.filter({ hasText: refuse })).toContainText("refusé");
    // Le brouillon reste, sur le serveur, avec son texte.
    const url = new URL("/api/v1/drafts", page.url()).href;
    const liste = await (await page.request.get(url)).json();
    expect(liste.brouillons.filter((b) => b.objet === "Refusée")).toHaveLength(1);
    expect(exemplaires(boites.auteur, "Gesendet", "Refusée")).toHaveLength(0);
  } finally {
    relais.kill();
  }
});

test("nomme le destinataire refusé quand les autres reçoivent la lettre", async ({ page, instance }) => {
  const boites = preparer();
  const relais = await pieger(page, instance);
  try {
    await entrer(page, instance.base, boites.auteur);
    const g = gestes(page);
    const refuse = `refuse-${boites.jeton}@recette.test`;
    await g.ecrire([boites.correspondant, refuse], "En partie refusée");
    await g.envoyer();
    await rouvrirLettreARevoir(page);
    const reponses = page
      .getByRole("list", { name: "Réponse du serveur à chaque destinataire" })
      .getByRole("listitem");
    await expect(reponses.filter({ hasText: refuse })).toContainText("refusé");
    await expect(reponses.filter({ hasText: boites.correspondant })).toContainText("accepté");
    await expect
      .poll(() => exemplaires(boites.correspondant, "INBOX", "En partie refusée"))
      .toHaveLength(1);
    await expect
      .poll(() => exemplaires(boites.auteur, "Gesendet", "En partie refusée"))
      .toHaveLength(1);
  } finally {
    relais.kill();
  }
});

test("relance seule la copie dans Envoyés quand elle échoue après l’envoi", async ({ page, instance }) => {
  const boites = preparer();
  await entrer(page, instance.base, boites.auteur);
  const g = gestes(page);
  await g.ecrire([boites.correspondant], "Copie relancée");
  banc("ecarter-envoyes", boites.auteur);
  const recu = await g.envoyer();
  await expect(lettrePartie(page)).toBeVisible();
  // La lettre est partie, mais sa copie attend : Envoyés a changé de nom.
  await expect.poll(() => exemplaires(boites.correspondant, "INBOX", "Copie relancée")).toHaveLength(1);
  expect(await g.etat(recu)).toBe("accepte");
  banc("rendre-envoyes", boites.auteur);
  await expect.poll(() => g.etat(recu), { timeout: 90_000 }).toBe("classe");
  expect(exemplaires(boites.auteur, "Gesendet", "Copie relancée")).toHaveLength(1);
  // La relance n’a soumis la lettre qu’une fois.
  expect(exemplaires(boites.correspondant, "INBOX", "Copie relancée")).toHaveLength(1);
});

test("passe de la réponse rapide au composeur, le réduit puis le reprend", async ({ page, instance }) => {
  const boites = preparer();
  await entrer(page, instance.base, boites.auteur);
  const g = gestes(page);
  await page.locator("main [data-fil]", { hasText: "Plan de visite" }).click();
  await g.bouton("Répondre").click();
  const rapide = page.getByRole("region", { name: "Réponse rapide" });
  await rapide.getByRole("textbox", { name: "Contenu du message" }).fill("Je passe jeudi.");
  await rapide.getByRole("button", { name: "Agrandir", exact: true }).click();
  await expect(g.corps).toContainText("Je passe jeudi.");
  await expect(g.bouton(`Corriger ${boites.correspondant}`)).toBeVisible();
  await g.bouton("Réduire").click();
  await page.getByRole("button", { name: /Retour/ }).click();
  await page
    .getByRole("button", { name: `Reprendre la rédaction · ${REPONSE}` })
    .click();
  await expect(g.corps).toContainText("Je passe jeudi.");
  const recu = await g.envoyer();
  await expect(lettrePartie(page)).toBeVisible();
  await expect.poll(() => g.etat(recu), { timeout: 60_000 }).toBe("classe");
  await expect.poll(() => exemplaires(boites.correspondant, "INBOX", REPONSE)).toHaveLength(1);
  const [lettre] = exemplaires(boites.correspondant, "INBOX", REPONSE);
  expect(lettre.texte).toContain("Je passe jeudi.");
});
