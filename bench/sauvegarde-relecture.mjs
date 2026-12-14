// Sonde d’acceptation de la carte « Sauvegarder, restaurer et migrer le schéma » : après la
// restauration sur l’instance vidée, la boîte se reconnecte et retrouve ce que la sonde de
// préparation a laissé dans le fichier d’échange (`PLI_ECHANGE`). Le brouillon, l’envoi accepté avec son
// reçu et sans nouvel envoi, l’expéditeur refusé, le fil en pile, le fichier à l’identique
// et ses deux liens, l’un ouvert, l’autre toujours révoqué.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
import { connecter, ouvrirNavigateur } from "./navigateur.mjs";
import { recues } from "./redaction-commune.mjs";

const base = process.argv[2];
assert(process.env.PLI_ECHANGE, "La recette prête un fichier d’échange dans PLI_ECHANGE.");
const avant = JSON.parse(readFileSync(process.env.PLI_ECHANGE, "utf8"));
assert(avant.boite, "La sonde de préparation a laissé de quoi reconnaître la boîte.");
const api = (route) => new URL(`/api/v1${route}`, base).href;
const ouvrir = async (chemin) =>
  (await fetch(new URL(chemin, base), { redirect: "manual" })).status;

const navigateur = await ouvrirNavigateur();
try {
  const page = await navigateur.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(15000);
  // Aucune session ne survit à la restauration : la boîte se reconnecte.
  await connecter(page, base, avant.boite, avant.boite);
  const lire = async (route) => (await page.request.get(api(route))).json();

  const lu = await page.request.get(api(`/drafts/${avant.brouillon}`));
  const brouillon = Number(
    lu.status() === 200 && (await lu.json()).objet === "Brouillon à garder",
  );

  // L’envoi garde son reçu, et le correspondant ne reçoit pas une seconde lettre.
  const { envois } = await lire("/sends");
  const envoi = envois.find((e) => e.objet === avant.objet_envoi);
  await pause(5000);
  const lettres = await recues(avant.correspondant, 1);
  const recu = Number(
    ["accepte", "classe"].includes(envoi?.etat) &&
      lettres.filter((l) => l.objet === avant.objet_envoi).length === 1,
  );

  const decision = await lire(
    `/screener/decisions?${new URLSearchParams({ adresse: avant.refuse })}`,
  );
  const refuse = Number(decision.etat === "refuse");

  const pile = await lire("/views/repondre_plus_tard");
  const enPile = Number(
    [...pile.nouveaux, ...pile.deja_vus].some((f) => f.id === avant.fil),
  );

  const contenu = await page.request.get(api(`/files/${avant.fichier}/content`));
  const fichier = Number(
    contenu.status() === 200 &&
      createHash("sha256").update(await contenu.body()).digest("hex") === avant.empreinte,
  );

  const lien = Number((await ouvrir(avant.lien_valable)) === 200);
  const revoque = Number((await ouvrir(avant.lien_revoque)) === 410);

  console.log(
    JSON.stringify({ brouillon, recu, refuse, pile: enPile, fichier, lien, revoque }),
  );
} finally {
  await navigateur.close();
}
