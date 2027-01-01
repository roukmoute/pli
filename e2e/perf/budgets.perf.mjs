// Les budgets de latence du cahier, mesurés parcours par parcours sur le serveur release.
// Les traces vont dans target/perf/traces (PLI_PERF_TRACES pour un autre dossier).
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { cpus, platform, release, totalmem } from "node:os";
import { join } from "node:path";
import { request, test } from "@playwright/test";
import { racine } from "../banc.mjs";
import { activer, fournisseur, profil, serveur } from "./banc.mjs";
import { ecrire, RESEAU } from "./mesures.mjs";
import * as parcours from "./parcours.mjs";

const dossier = process.env.PLI_PERF_TRACES || join(racine, "target/perf/traces");

test.describe.configure({ mode: "serial" });

let banc;
let conditions;

test.beforeAll(async ({ browser }) => {
  banc = await serveur();
  const api = await request.newContext();
  await profil(api, banc);
  const fonctions = await activer(api, banc);
  await api.dispose();
  const navigateur = `Chromium ${browser.version()}`;
  const messagerie = fournisseur();
  conditions = (cache, jeu) => ({
    jeu,
    cache,
    fournisseur: messagerie,
    navigateur,
    appareil: "bureau",
    fenetre_px: [1440, 900],
    reseau: RESEAU,
  });
  const processeurs = cpus();
  await mkdir(dossier, { recursive: true });
  await writeFile(
    join(dossier, "conditions.json"),
    `${JSON.stringify(
      {
        date: new Date().toISOString(),
        version: execFileSync("git", ["describe", "--tags", "--dirty"], {
          cwd: racine,
          encoding: "utf8",
        }).trim(),
        navigateur,
        fournisseur: messagerie,
        node: process.version,
        machine: {
          processeur: processeurs[0].model,
          coeurs: processeurs.length,
          memoire_gio: Math.round(totalmem() / 2 ** 30),
          systeme: `${platform()} ${release()}`,
        },
        reseau: RESEAU,
        fonctions,
      },
      null,
      2,
    )}\n`,
  );
});

test.afterAll(async () => banc?.arreter());

const PARCOURS = [
  ["retour_reception", (b) => parcours.retourReception(b, banc, conditions)],
  ["ouvrir_fil", (b) => parcours.ouvrirFil(b, banc, conditions)],
  ["supprimer", (b) => parcours.supprimer(b, banc, conditions)],
  ["premiere_page-froid", (b) => parcours.premierePage(b, banc, conditions)],
  ["premiere_page-rattachement", (b) => parcours.premierRattachement(b, banc, conditions)],
  ["recherche", (b) => parcours.rechercher(b, conditions)],
  ["notification", (b) => parcours.notification(b, banc, conditions)],
  ["accepter_expediteur", (b) => parcours.accepterExpediteur(b, banc, conditions)],
];

for (const [nom, mesurer] of PARCOURS)
  test(nom, async ({ browser }) => {
    await ecrire(dossier, nom, await mesurer(browser));
  });
