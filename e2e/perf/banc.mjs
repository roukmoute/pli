// Serveurs et boîtes des parcours chronométrés : le serveur release du dépôt, joint
// directement au GreenMail du banc, sans relais qui retienne ses réponses.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { binaire, demarrer, racine } from "../banc.mjs";

const outil = join(racine, "e2e/perf/boites.py");

/** Commande de `boites.py`, qui rend une ligne JSON. */
export function boites(...arguments_) {
  return JSON.parse(
    execFileSync("python3", ["-B", outil, ...arguments_.map(String)], {
      encoding: "utf8",
    }),
  );
}

/**
 * Lance le serveur release sur un dossier de données neuf ; `preparer` peut garnir la
 * base qu’il vient de créer avant la première page.
 */
export async function serveur(preparer = async () => {}) {
  const dossier = await mkdtemp(join(tmpdir(), "pli-perf-"));
  const jeton = randomBytes(32).toString("hex");
  const processus = demarrer(binaire, [], {
    ...process.env,
    NO_COLOR: "1",
    WEBMAIL_LISTEN: "127.0.0.1:0",
    WEBMAIL_WEB_DIR: join(racine, "web/dist"),
    WEBMAIL_DATA_DIR: dossier,
    WEBMAIL_SECRET_KEY: randomBytes(32).toString("hex"),
    WEBMAIL_ADMIN_TOKEN: jeton,
    WEBMAIL_ALLOW_TEST_PROFILE: "1",
  });
  try {
    const port = Number((await processus.ligne(/address=127\.0\.0\.1:(\d+)/))[1]);
    await preparer(dossier);
    return {
      base: `http://127.0.0.1:${port}`,
      jeton,
      async arreter() {
        try {
          await processus.arreter();
        } finally {
          await rm(dossier, { recursive: true, force: true });
        }
      },
    };
  } catch (erreur) {
    await processus.arreter();
    await rm(dossier, { recursive: true, force: true });
    throw erreur;
  }
}

/** Active le profil fictif du banc vers les ports IMAPS et SMTPS de GreenMail. */
export async function profil(request, { base, jeton }) {
  const url = `${base}/api/admin/v1/servers`;
  const headers = { Authorization: `Bearer ${jeton}` };
  const catalogue = await (await request.get(url, { headers })).json();
  const fictif = catalogue.presets.find((p) => p.local_test);
  fictif.imap.port = Number(process.env.PLI_BENCH_IMAPS_PORT);
  fictif.smtp.port = Number(process.env.PLI_BENCH_SMTPS_PORT);
  const reponse = await request.post(url, {
    headers,
    data: {
      profile: fictif,
      credentials: { username: "alice@recette.test", password: "alice-test" },
    },
  });
  if (!reponse.ok()) throw new Error(`Profil fictif : HTTP ${reponse.status()}`);
}

/** Version de GreenMail fixée par le banc. */
export function fournisseur() {
  const compose = execFileSync("grep", ["-o", "greenmail/standalone:[^\"' ]*", join(racine, "bench/docker-compose.yml")], {
    encoding: "utf8",
  }).trim();
  return `GreenMail ${compose.split(":").pop()}`;
}
