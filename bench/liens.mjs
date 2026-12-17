// Sonde d’acceptation de la carte « Partager un fichier par lien révocable » : un fichier
// importé dans « Mes fichiers » est partagé par un lien que la rédaction insère dans un
// nouveau message, en annonçant son échéance et sa portée. Le correspondant reçoit le lien,
// qui télécharge le fichier sans session ; la base ne garde du jeton que son empreinte.
import { createHash } from "node:crypto";
import { ouvrirSansSession, sql } from "./liens-commun.mjs";
import { entrer, importer, mesFichiers } from "./mes-fichiers-commun.mjs";
import { ouvrirNavigateur } from "./navigateur.mjs";
import { banc, gestes, recues } from "./redaction-commune.mjs";

const base = process.argv[2];
const boite = banc("boite");
const correspondant = banc("boite");
const NOM = "rapport-partage.txt";
const OCTETS = Buffer.alloc(2048, "Rapport partagé. ");
const LIEN = /https?:\/\/\S+?\/p\/[0-9a-f]{64}/;

const navigateur = await ouvrirNavigateur();
try {
  const page = await entrer(navigateur, base, boite);
  await mesFichiers(page, base);
  await importer(page, [{ name: NOM, mimeType: "text/plain", buffer: OCTETS }]);

  const { bouton, ecrire, saisir, accepte } = gestes(page, boite);
  await ecrire(correspondant, "Rapport partagé");
  await saisir("Voici le rapport. ");
  await bouton("Plus d’options").click();
  await bouton("Insérer un lien de partage").click();
  const choix = page.getByRole("dialog", { name: "Insérer un lien de partage" });
  await choix.getByRole("button", { name: NOM, exact: true }).click();
  await page.getByRole("button", { name: "Insérer le lien", exact: true }).click();
  const statut = page.getByRole("status").filter({ hasText: "Lien de partage inséré" });
  await statut.waitFor();
  const annonce = Number(
    /^Lien de partage inséré : rapport-partage\.txt\. Toute personne qui a le lien peut le télécharger jusqu’au \d{1,2} \S+ \d{4}\.$/.test(
      (await statut.textContent()).trim(),
    ),
  );
  await bouton("Envoyer").click();
  await accepte();

  const lettres = await recues(correspondant, 1);
  const avecLien = lettres.filter((lettre) => LIEN.test(lettre.texte));
  const url = avecLien[0]?.texte.match(LIEN)?.[0];
  const ouvert = url ? await ouvrirSansSession(url) : undefined;
  const identique = Number(ouvert?.statut === 200 && ouvert.octets.equals(OCTETS));
  const jeton = url?.split("/p/")[1] ?? "";
  const empreinte = createHash("sha256").update(jeton).digest("hex");
  const gardes = sql("SELECT token_hash FROM share_links");
  const hache = Number(
    gardes.length === 1 &&
      gardes[0][0] === empreinte &&
      !JSON.stringify(sql("SELECT * FROM share_links")).includes(jeton),
  );
  console.log(JSON.stringify({ annonce, recues: avecLien.length, identique, hache }));
} finally {
  await navigateur.close();
}
