// Sonde d’acceptation de la carte « Partager un fichier par lien révocable » : un lien révoqué
// dans « Mes fichiers », un lien expiré, le lien d’un fichier supprimé et un jeton inventé
// répondent tous 410, d’une même réponse qui ne dit rien du fichier.
import assert from "node:assert/strict";
import { ouvrirSansSession, sql } from "./liens-commun.mjs";
import { entrer, importer, lire, mesFichiers } from "./mes-fichiers-commun.mjs";
import { ouvrirNavigateur } from "./navigateur.mjs";
import { banc } from "./redaction-commune.mjs";

const base = process.argv[2];
const boite = banc("boite");
const api = (route) => new URL(`/api/v1${route}`, base).href;

const navigateur = await ouvrirNavigateur();
try {
  const page = await entrer(navigateur, base, boite);
  await mesFichiers(page, base);
  await importer(page, [
    { name: "garde.txt", mimeType: "text/plain", buffer: Buffer.from("Gardé.\n") },
    { name: "jete.txt", mimeType: "text/plain", buffer: Buffer.from("Jeté.\n") },
  ]);
  const { entrees } = await lire(page, base);
  const id = (nom) => entrees.find((entree) => entree.nom === nom).id;
  const creer = async (fichier) =>
    (await page.request.post(api(`/files/${fichier}/links`), { data: { jours: 7 } })).json();
  const premier = await creer(id("garde.txt"));
  const second = await creer(id("garde.txt"));
  const troisieme = await creer(id("jete.txt"));

  // Mes fichiers montre les deux liens de garde.txt ; le premier de la liste est révoqué.
  await page.getByRole("button", { name: "Liens de partage garde.txt", exact: true }).click();
  const dialogue = page.getByRole("dialog", { name: "Liens de partage de garde.txt" });
  const liste = dialogue.getByRole("list", { name: "Liens valables" });
  await liste.getByRole("listitem").nth(1).waitFor();
  await liste.getByRole("button", { name: "Révoquer", exact: true }).first().click();
  await dialogue.getByText("Lien révoqué : il ne s’ouvre plus.", { exact: true }).waitFor();
  await dialogue.getByRole("button", { name: "Fermer", exact: true }).click();
  const restants = await (await page.request.get(api(`/files/${id("garde.txt")}/links`))).json();
  const garde = restants.some((lien) => lien.id === premier.id);
  const [revoque, expire] = garde ? [second, premier] : [premier, second];

  // Le temps passe pour le lien restant ; le fichier du troisième est supprimé.
  sql(
    "UPDATE share_links SET created_at = unixepoch() - 120, expires_at = unixepoch() - 60 WHERE id = ?",
    expire.id,
  );
  const suppression = page.waitForResponse(
    (reponse) =>
      reponse.request().method() === "DELETE" &&
      new URL(reponse.url()).pathname === `/api/v1/files/${id("jete.txt")}`,
  );
  await page.getByRole("button", { name: "Supprimer jete.txt", exact: true }).click();
  await page.getByRole("button", { name: "Supprimer définitivement", exact: true }).click();
  await page
    .getByRole("button", { name: "Supprimer jete.txt", exact: true })
    .waitFor({ state: "detached" });
  // La ligne part dès le geste ; son lien ne s’éteint qu’à la suppression confirmée.
  assert((await suppression).ok());

  const ouvrir = (chemin) => ouvrirSansSession(new URL(chemin, base).href);
  const reponses = [
    await ouvrir(revoque.chemin),
    await ouvrir(expire.chemin),
    await ouvrir(troisieme.chemin),
    await ouvrir(`/p/${"0".repeat(64)}`),
  ];
  const corps = reponses.map((reponse) => reponse.octets.toString("utf8"));
  const muettes = Number(
    corps.every((texte) => texte === corps[0]) &&
      !/garde|jete|txt/.test(corps[0]),
  );
  const [r, e, s, i] = reponses.map((reponse) => reponse.statut);
  console.log(
    JSON.stringify({ revoque: r, expire: e, supprime: s, invente: i, muettes }),
  );
} finally {
  await navigateur.close();
}
