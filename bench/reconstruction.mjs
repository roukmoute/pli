import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";

const base = process.argv[2];
const chemin = (nom) => fileURLToPath(new URL(nom, import.meta.url));
const banc = (...args) =>
  execFileSync("python3", ["-B", chemin("./reconstruction.py"), ...args], {
    encoding: "utf8",
  }).trim();
const adresse = banc("--preparer");
// Jeton d’administration et identifiants fictifs du seul service de recette.
const JETON = "jeton-fictif-acceptation";
const TEMOIN = { username: "alice@recette.test", password: "alice-test" };

const relais = spawn("python3", ["-B", chemin("./relais_imap.py"), adresse], {
  stdio: ["pipe", "pipe", "inherit"],
});
const annonces = createInterface({ input: relais.stdout })[
  Symbol.asyncIterator
]();
async function annonce(attendue) {
  for (;;) {
    const { value, done } = await annonces.next();
    if (done) throw new Error(`Le relais s’est arrêté avant « ${attendue} ».`);
    if (value === attendue) return value;
  }
}
const port = (await annonces.next()).value;

async function attendre(lire, accepte, delai = 30000) {
  const fin = Date.now() + delai;
  let valeur;
  do {
    valeur = await lire();
    if (accepte(valeur)) return valeur;
    await pause(150);
  } while (Date.now() < fin);
  throw new Error("Résultat attendu : " + JSON.stringify(valeur));
}

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({
    viewport: { width: 1280, height: 900 },
  });
  page.setDefaultTimeout(12000);
  const api = (route) => new URL("/api/v1" + route, base).href;
  const lire = async (route) => (await page.request.get(api(route))).json();
  const objets = async (route) => {
    const liste = await lire(route);
    return [...liste.nouveaux, ...liste.deja_vus].map((fil) => fil.objet);
  };
  const fil = async (route, objet) => {
    const liste = await lire(route);
    return [...liste.nouveaux, ...liste.deja_vus].find(
      (f) => f.objet === objet,
    );
  };
  const operation = async (demande) => {
    const id = randomUUID();
    const reponse = await page.request.post(api("/operations"), {
      data: { id, ...demande },
    });
    assert.equal(reponse.status(), 200, await reponse.text());
    return id;
  };
  const etat = async (id) => (await lire(`/operations/${id}`)).etat;

  // La lecture IMAP du profil en service passe désormais par le relais.
  const serveurs = new URL("/api/admin/v1/servers", base).href;
  const autorisation = { Authorization: `Bearer ${JETON}` };
  const catalogue = await (
    await page.request.get(serveurs, { headers: autorisation })
  ).json();
  const { id, ...profil } = catalogue.servers.find((s) => s.active);
  const bascule = await page.request.put(`${serveurs}/${id}`, {
    headers: autorisation,
    data: {
      profile: { ...profil, imap: { ...profil.imap, port: Number(port) } },
      credentials: TEMOIN,
    },
  });
  assert.equal(bascule.status(), 200, await bascule.text());

  await connecter(page, base, adresse, adresse, true);
  const dossiers = (await lire("/folders")).folders;
  const numero = (nom) => dossiers.find((d) => d.path === nom).id;
  const projets = `/folders/${numero("Projets")}/messages`;
  const archives = `/folders/${numero("Archives")}/messages`;
  await attendre(
    () => objets("/views/reception"),
    (o) => o.length === 3,
  );
  await attendre(
    () => objets(projets),
    (o) => o.length === 2,
  );

  // Une lettre supprimée depuis un autre client quitte la Réception à la reconnexion.
  banc("--supprimer", adresse, "Lettre à supprimer");
  const reconnexion = await page.request.post(api("/session"), {
    data: { address: adresse, password: adresse },
  });
  assert.equal(reconnexion.status(), 200);
  const reception = await attendre(
    () => objets("/views/reception"),
    (o) => !o.includes("Lettre à supprimer"),
  );
  const supprimees = Number(
    reception.includes("Lettre gardée") && reception.length === 2,
  );

  // Une lettre arrive pendant le déplacement d’une autre vers Archives.
  const aArchiver = await fil("/views/reception", "Lettre à archiver");
  const archivage = await operation({
    type: "archiver",
    vue: "reception",
    cibles: [aArchiver.id],
  });
  await annonce("livré");
  await attendre(
    () => etat(archivage),
    (e) => e === "confirmee",
  );
  const tri = async () =>
    (await lire("/screener")).senders.find(
      (s) => s.address === "atelier@recette.test",
    )?.message_count ?? 0;
  const arrivees = await attendre(tri, (n) => n > 0);
  const archivees = (
    await attendre(
      () => objets(archives),
      (o) => o.length > 0,
    )
  ).filter((o) => o === "Lettre à archiver").length;
  assert.ok(!(await objets("/views/reception")).includes("Lettre à archiver"));

  // Une étoile reste en attente pendant que la messagerie recrée Projets.
  const projetB = await fil(projets, "Projet B");
  const marque = await operation({
    type: "marquer_pile",
    pile: "repondre_plus_tard",
    vue: `dossier/${numero("Projets")}`,
    cibles: [projetB.id],
  });
  await attendre(
    () => etat(marque),
    (e) => e === "confirmee",
  );
  const projetA = await fil(projets, "Projet A");
  const etoile = await operation({
    type: "etoile",
    vue: `dossier/${numero("Projets")}`,
    cibles: [projetA.id],
  });
  await annonce("retenu");
  banc("--regenerer", adresse);
  relais.stdin.write("couper\n");
  // La visite du dossier réveille la synchronisation, qui reconstruit Projets.
  const apres = await attendre(
    () => objets(projets),
    (o) => o.includes("Projet Z"),
    60000,
  );
  const a_verifier = Number(
    (await attendre(
      () => etat(etoile),
      (e) => e !== "en_attente",
      60000,
    )) === "a_verifier",
  );
  const intactes = Number(
    !JSON.parse(banc("--drapeaux", adresse, "Projets", "Projet Z")).includes(
      "\\Flagged",
    ),
  );
  const lettres = apres.length;
  const marques = (await objets("/views/repondre_plus_tard")).filter(
    (o) => o === "Projet B",
  ).length;

  // Le navigateur montre le dossier reconstruit, sans doublon.
  await page.goto(new URL(`/dossier/${numero("Projets")}`, base).href);
  await page.getByRole("button", { name: /Projet Z/ }).waitFor();
  assert.equal(await page.getByRole("button", { name: /Projet B/ }).count(), 1);
  assert.equal(await page.getByRole("button", { name: /Projet A/ }).count(), 0);

  console.log(
    JSON.stringify({
      supprimees,
      arrivees,
      archivees,
      a_verifier,
      intactes,
      lettres,
      marques,
      tri: await tri(),
    }),
  );
} finally {
  await navigateur.close();
  relais.kill();
}
