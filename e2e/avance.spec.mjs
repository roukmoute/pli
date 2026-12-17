// Jalon Avancé de bout en bout : lettre signée rédigée d’après un modèle, envoi programmé
// puis annulé, absence et redirection chez Infomaniak, panne de kDrive, connexion fédérée,
// et chargement à la demande des modules Fichiers et OpenPGP. Chaque test a son service
// neuf et ses boîtes jetables ; un test qui règle l’absence ou kDrive demande sa propre
// fausse API Infomaniak (`infomaniak`), et la connexion fédérée passe par le Dex du banc.
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { connecter } from "../bench/navigateur.mjs";
import {
  analyser,
  boites,
  cles,
  garderCles,
  openpgp,
  phrase,
  sources,
} from "../bench/openpgp.mjs";
import { gestes, recues } from "../bench/redaction-commune.mjs";
import { INFOMANIAK } from "./banc.mjs";
import { expect, test } from "./instance.mjs";

test.use({ ignoreHTTPSErrors: true });
test.describe.configure({ timeout: 240_000 });

const banc = (script, ...args) =>
  execFileSync(
    "python3",
    ["-B", fileURLToPath(new URL(`../bench/${script}`, import.meta.url)), ...args],
    { encoding: "utf8" },
  ).trim();
const { jeton: JETON, hebergement: HEBERGEMENT, drive: DRIVE } = INFOMANIAK;

/**
 * Entre dans la boîte ; une navigation coupée par la machine repart deux fois au plus. Une
 * boîte jetable a son adresse pour secret.
 */
async function entrer(page, base, adresse, secret = adresse) {
  page.setDefaultNavigationTimeout(30_000);
  for (let essai = 0; ; essai += 1) {
    try {
      await connecter(page, base, adresse, secret);
      return;
    } catch (erreur) {
      const coupure = /ERR_NETWORK_CHANGED|chrome-error:\/\/chromewebdata|page\.goto: Timeout/.test(
        String(erreur),
      );
      if (essai === 2 || !coupure) throw erreur;
    }
  }
}

/** Ouvre une page du menu de l’avatar. */
async function menu(page, adresse, lien) {
  await page.locator('header a[href="/compte"]').filter({ hasText: adresse }).click();
  await page.getByRole("link", { name: lien, exact: true }).click();
  await page.getByRole("heading", { name: lien, level: 1 }).waitFor();
}

/** Partie signée, octet pour octet, et signature détachée d’une lettre multipart/signed. */
function separer(brute) {
  const texte = brute.toString("latin1");
  const frontiere = /boundary="?([^";\r\n]+)"?/i.exec(texte)[1];
  const [, signee, signature] = texte.split(`--${frontiere}`);
  const armure = /-----BEGIN PGP SIGNATURE-----[\s\S]+?-----END PGP SIGNATURE-----/.exec(
    signature,
  )[0];
  // La partie signée commence après la fin de ligne de la frontière et s’arrête avant
  // celle de la frontière suivante (RFC 3156).
  return { signee: Buffer.from(signee.slice(2, -2), "latin1"), armure };
}

test("envoie une lettre signée rédigée d’après un modèle, que le correspondant vérifie", async ({
  page,
  instance,
}) => {
  const { adresse, correspondant } = boites();
  const cle = await cles(adresse, "phrase du jalon avancé");
  await entrer(page, instance.base, adresse);
  const geste = gestes(page, adresse);
  const api = (route) => new URL(`/api/v1${route}`, page.url()).href;
  const modele = await page.request.post(api("/templates"), {
    data: {
      nom: "Relevé mensuel",
      objet: "Relevé de décembre",
      texte: "Voici le relevé du mois.",
      html: "",
    },
  });
  expect(modele.ok(), await modele.text()).toBe(true);
  await garderCles(page, geste, adresse, cle);

  await geste.ecrire(correspondant, "");
  // Modèles, signature et pièces de kDrive s’ouvrent depuis « Plus d’options ».
  await geste.bouton("Plus d’options").click();
  await geste.bouton("Insérer un modèle").click();
  await page
    .getByRole("dialog", { name: "Insérer un modèle" })
    .getByRole("button", { name: "Relevé mensuel", exact: true })
    .click();
  await page.getByText("Modèle inséré : Relevé mensuel", { exact: true }).waitFor();
  await geste.bouton("Plus d’options").click();
  await page.getByRole("checkbox", { name: "Signer", exact: true }).check();
  await page.keyboard.press("Escape");
  await geste.bouton("Envoyer").click();
  await phrase(page, cle.phrase);
  await geste.accepte();

  // Le correspondant vérifie la signature avec la clé publique de l’auteur, sans le webmail.
  const [brute] = await sources(correspondant, 1);
  const { signee, armure } = separer(brute);
  const verification = await openpgp.verify({
    message: await openpgp.createMessage({ binary: signee }),
    signature: await openpgp.readSignature({ armoredSignature: armure }),
    verificationKeys: await openpgp.readKey({ armoredKey: cle.publique }),
  });
  await verification.signatures[0].verified;
  // La partie signée porte le texte du modèle, dans son codage de transfert.
  expect(analyser(signee).texte).toContain("Voici le relevé du mois.");
  const [recue] = await recues(correspondant, 1);
  expect(recue.objet).toBe("Relevé de décembre");
});

test("programme un envoi puis l’annule : rien n’arrive, et le brouillon reste", async ({
  page,
  instance,
}) => {
  const numero = banc("programmation.py", "boite");
  const [auteur, destinataire] = [`programme-${numero}`, `destinataire-${numero}`].map(
    (nom) => `${nom}@recette.test`,
  );
  await entrer(page, instance.base, auteur);
  const geste = gestes(page, auteur);
  await geste.ecrire(destinataire, "Envoi programmé puis annulé");
  await geste.saisir("Cette lettre ne doit jamais partir.");

  // Deux minutes plus tard, à la minute près, dans le fuseau du navigateur.
  const echeance = await page.evaluate(() => {
    const instant = new Date(Date.now() + 120_000);
    const deux = (n) => String(n).padStart(2, "0");
    return {
      date: `${instant.getFullYear()}-${deux(instant.getMonth() + 1)}-${deux(instant.getDate())}`,
      heure: `${deux(instant.getHours())}:${deux(instant.getMinutes())}`,
      ms: new Date(instant).setSeconds(0, 0),
    };
  });
  await geste.bouton("Options d’envoi").click();
  await geste.bouton("Plus tard, à une heure programmée…").click();
  const programmer = page.getByRole("dialog", { name: "Programmer l’envoi" });
  await programmer.getByLabel("Date", { exact: true }).fill(echeance.date);
  await programmer.getByLabel("Heure", { exact: true }).fill(echeance.heure);
  await programmer.getByRole("button", { name: "Programmer l’envoi", exact: true }).click();
  await page.getByText(/^Envoi programmé pour le /).first().waitFor();

  await page.goto(new URL("/envois", page.url()).href);
  const attente = page.getByRole("list", { name: "Envois en attente" });
  await attente
    .getByRole("listitem")
    .filter({ hasText: "Envoi programmé puis annulé" })
    .getByRole("button", { name: "Annuler l’envoi", exact: true })
    .click();
  await expect(
    page.getByRole("list", { name: "Envois" }).getByRole("listitem").filter({
      hasText: "Envoi programmé puis annulé",
    }),
  ).toContainText("Annulé");

  // L’échéance passée, la boîte du destinataire reste vide.
  await pause(Math.max(0, echeance.ms - Date.now()) + 15_000);
  expect(JSON.parse(banc("programmation.py", "recus", destinataire))).toEqual([]);
  const brouillons = await (await page.request.get(new URL("/api/v1/drafts", page.url()).href)).json();
  expect(JSON.stringify(brouillons)).toContain("Envoi programmé puis annulé");
});

test.describe("avec une fausse API Infomaniak", () => {
  test.use({ infomaniak: true });

  test("règle une absence et une redirection chez Infomaniak, puis relit leur état", async ({
    page,
    instance,
  }) => {
    const adresse = banc("regles.py", "boite");
    const nom = adresse.split("@")[0];
    const chezHebergeur = async (suite) => {
      const url = `${instance.infomaniak}/1/mail_hostings/${HEBERGEMENT}/mailboxes/${nom}${suite}`;
      const reponse = await page.request.get(url, {
        headers: { Authorization: `Bearer ${JETON}` },
      });
      expect(reponse.status()).toBe(200);
      return (await reponse.json()).data;
    };
    await entrer(page, instance.base, adresse);
    await menu(page, adresse, "Règles");
    const jeton = page.getByRole("form", { name: "Jeton d’API Infomaniak" });
    await jeton.getByLabel("Jeton d’API", { exact: true }).fill(JETON);
    await jeton.getByLabel("Identifiant du Service Mail").fill(String(HEBERGEMENT));
    await jeton.getByRole("button", { name: "Enregistrer le jeton" }).click();
    await page.getByText("Aucune règle chez Infomaniak pour cette boîte.").waitFor();
    await menu(page, adresse, "Absence et redirection");

    const reponse = page.getByRole("region", { name: "Réponse d’absence" });
    await reponse.getByLabel("Message envoyé en réponse").fill("Absent jusqu’au 8 janvier.");
    const borne = async (nom, date, heure) => {
      const groupe = reponse.getByRole("group", { name: nom, exact: true });
      await groupe.getByLabel("Date", { exact: true }).fill(date);
      await groupe.getByLabel("Heure", { exact: true }).fill(heure);
    };
    await borne("Début", "2027-01-04", "09:00");
    await borne("Fin", "2027-01-08", "18:00");
    await reponse.getByRole("button", { name: "Activer la réponse" }).click();
    await reponse.getByText("Réponse active :").waitFor();

    const redirection = page.getByRole("region", { name: "Redirection" });
    await redirection
      .getByLabel("Adresses de destination, séparées par des virgules")
      .fill("secours@recette.test");
    await redirection.getByRole("button", { name: "Rediriger", exact: true }).click();
    await redirection.getByText("Le courrier reçu part aussi vers :").waitFor();

    // Relu après un rechargement, l’état vient de l’hébergeur.
    await page.reload();
    await expect(reponse).toContainText("Absent jusqu’au 8 janvier.");
    await expect(redirection.getByRole("listitem")).toHaveText(["secours@recette.test"]);
    const modeles = await chezHebergeur("/auto_reply/model");
    const actif = modeles.find((modele) => modele.is_active);
    expect(actif?.message).toBe("Absent jusqu’au 8 janvier.");
    const transfert = await chezHebergeur("/forwarding_addresses");
    expect(transfert.is_enabled).toBe(true);
    expect(transfert.redirect_adresses.map((cible) => cible.email)).toEqual([
      "secours@recette.test",
    ]);
  });

  test("garde la lecture et la rédaction quand kDrive tombe en panne", async ({
    page,
    instance,
  }) => {
    const { adresse } = JSON.parse(banc("mes-fichiers.py", "boite"));
    await entrer(page, instance.base, adresse);
    await menu(page, adresse, "Réglages");
    const kdrive = page.getByRole("region", { name: "kDrive" });
    const liaison = kdrive.getByRole("form", { name: "Lier ce kDrive" });
    await liaison.getByLabel("Jeton d’API kDrive").fill(JETON);
    await liaison.getByLabel("Identifiant du kDrive").fill(String(DRIVE));
    await liaison.getByRole("button", { name: "Lier ce kDrive" }).click();
    await kdrive.getByText("kDrive de la recette", { exact: true }).waitFor();

    const panne = await page.request.put(`${instance.infomaniak}/pilotage/kdrive`, {
      data: { panne: true },
    });
    expect(panne.status()).toBe(204);

    // La lecture reste possible : le corps s’affiche dans son cadre isolé.
    await page.goto(new URL("/reception", page.url()).href);
    await page.locator("[data-fil]", { hasText: "Devis de l’atelier" }).click();
    await expect(
      page.frameLocator("main iframe").last().getByText("Voici le devis."),
    ).toBeVisible();

    // La rédaction aussi : le brouillon s’enregistre, et seul le sélecteur de kDrive le dit.
    const geste = gestes(page, adresse);
    await geste.ecrire("atelier@recette.test", "Réponse au devis");
    await geste.saisir("Merci pour le devis.");
    await geste.bouton("Enregistrer").click();
    await page.waitForURL(/\/ecrire\/[0-9a-f-]{36}$/);
    const brouillon = page.url().split("/").pop();
    await expect
      .poll(async () => {
        const lu = await page.request.get(new URL(`/api/v1/drafts/${brouillon}`, page.url()).href);
        return lu.ok() ? (await lu.json()).texte : "";
      })
      .toContain("Merci pour le devis.");
    await geste.bouton("Plus d’options").click();
    await geste.bouton("Joindre depuis kDrive").click();
    const selecteur = page.getByRole("dialog", { name: "Joindre depuis kDrive" });
    await expect(selecteur.getByRole("alert")).toHaveText(
      "kDrive ne répond pas : réessayez dans un instant.",
    );
    await expect(page.getByRole("alert")).toHaveCount(1);
  });
});

test("retrouve la boîte rattachée après une reconnexion par le Dex du banc", async ({
  page,
  instance,
}) => {
  const emetteur = process.env.PLI_APS_DEX_ISSUER;
  expect(emetteur, "make e2e démarre Dex sous le profil federation").toBeTruthy();
  // Dex ne renvoie que vers son adresse de recette : le parcours la rejoue chez l’instance.
  const RETOUR = "http://127.0.0.1:8080/api/v1/federation/retour";
  const reglage = await page.request.put(`${instance.direct}/api/admin/v1/federation`, {
    headers: { Authorization: `Bearer ${instance.jeton}` },
    data: {
      emetteur,
      client: "pli",
      secret: "pli-dex-secret-fictif",
      libelle: "Dex de recette",
      retour: RETOUR,
      creation: false,
    },
  });
  expect(reglage.ok(), await reglage.text()).toBe(true);
  /** Passe chez Dex avec l’identité d’Alice, puis rejoue son retour chez l’instance. */
  async function chezDex(geste) {
    // Le navigateur échoue à joindre l’adresse de recette, qui n’écoute pas ici.
    const echec = page.waitForEvent("requestfailed", (r) => r.url().startsWith(RETOUR));
    await geste();
    const formulaire = page.locator("input[name=login]");
    // Une session encore ouverte chez Dex renvoie sans redemander le secret.
    const premier = await Promise.race([
      formulaire.waitFor().then(
        () => "formulaire",
        () => "retour",
      ),
      echec.then(() => "retour"),
    ]);
    if (premier === "formulaire") {
      await formulaire.fill("alice@recette.test");
      await page.locator("input[name=password]").fill("alice-dex");
      await page.locator("button[type=submit]").click();
    }
    const { search } = new URL((await echec).url());
    await page.waitForURL(/^chrome-error:/);
    await page.goto(`${instance.base}/api/v1/federation/retour${search}`);
  }

  await entrer(page, instance.base, "alice@recette.test", "alice-test");
  await menu(page, "alice@recette.test", "Réglages");
  await chezDex(() =>
    page.getByRole("link", { name: "Rattacher mon identité (Dex de recette)" }).click(),
  );
  await page.getByText("Identité rattachée.").waitFor();

  await page.locator('header a[href="/compte"]').filter({ hasText: "alice@recette.test" }).click();
  await page.getByRole("button", { name: "Se déconnecter", exact: true }).click();
  await page.getByRole("heading", { name: "Connexion" }).waitFor();
  await chezDex(() => page.getByRole("link", { name: "Se connecter avec Dex de recette" }).click());
  await expect(page.locator('header a[href="/compte"]').filter({ hasText: "alice@recette.test" })).toBeVisible();
  const session = await (await page.request.get(`${instance.base}/api/v1/session`)).json();
  expect(session.address).toBe("alice@recette.test");
});

test("ne charge Fichiers et OpenPGP qu’à leur première utilisation", async ({
  page,
  instance,
}) => {
  const { adresse } = boites();
  // Chaque fichier JavaScript reçu, avec ce qu’il apporte.
  const charges = [];
  page.on("response", async (reponse) => {
    const chemin = new URL(reponse.url()).pathname;
    if (!chemin.endsWith(".js")) return;
    const texte = await reponse.text().catch(() => "");
    charges.push({
      chemin,
      fichiers: texte.includes("/files/attachments"),
      openpgp: texte.includes("OpenPGP.js"),
    });
  });
  const module = (nom) => charges.filter((fichier) => fichier[nom]).map((f) => f.chemin);
  const etapes = {};
  const relever = async (etape) => {
    await page.waitForLoadState("networkidle");
    etapes[etape] = { fichiers: module("fichiers"), openpgp: module("openpgp") };
  };

  await entrer(page, instance.base, adresse);
  await page.getByRole("heading", { name: "Réception" }).first().waitFor();
  await relever("reception");
  expect(etapes.reception).toEqual({ fichiers: [], openpgp: [] });

  await gestes(page, adresse).bouton("Menu").click();
  await page.getByRole("dialog").getByRole("link", { name: "Fichiers", exact: true }).click();
  await page.getByRole("heading", { name: "Fichiers", level: 1 }).waitFor();
  await relever("fichiers");
  expect(etapes.fichiers.fichiers).toHaveLength(1);
  expect(etapes.fichiers.openpgp).toEqual([]);

  const cle = await cles(adresse, "phrase de la trace");
  await garderCles(page, gestes(page, adresse), adresse, cle);
  await relever("openpgp");
  expect(etapes.openpgp.openpgp).toHaveLength(1);

  const dossier = fileURLToPath(new URL("../bench/traces/e2e/", import.meta.url));
  await mkdir(dossier, { recursive: true });
  await writeFile(`${dossier}chargement-a-la-demande.json`, `${JSON.stringify(etapes, null, 2)}\n`);
});
