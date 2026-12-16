// Serveurs et boîtes des parcours chronométrés : le serveur release du dépôt, joint
// directement au GreenMail du banc, sans relais qui retienne ses réponses.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { binaire, demarrer, fausseApi, INFOMANIAK, racine } from "../banc.mjs";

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
 * Lance le serveur release sur un dossier de données neuf, joint à sa propre fausse API
 * Infomaniak ; `preparer` peut garnir la base qu’il vient de créer avant la première page.
 */
export async function serveur(preparer = async () => {}) {
  const dossier = await mkdtemp(join(tmpdir(), "pli-perf-"));
  const jeton = randomBytes(32).toString("hex");
  const fausse = demarrer(fausseApi, []);
  const infomaniak = (await fausse.ligne(/^http:\/\/127\.0\.0\.1:\d+$/))[0];
  const processus = demarrer(binaire, [], {
    ...process.env,
    NO_COLOR: "1",
    WEBMAIL_LISTEN: "127.0.0.1:0",
    WEBMAIL_WEB_DIR: join(racine, "web/dist"),
    WEBMAIL_DATA_DIR: dossier,
    WEBMAIL_SECRET_KEY: randomBytes(32).toString("hex"),
    WEBMAIL_ADMIN_TOKEN: jeton,
    WEBMAIL_ALLOW_TEST_PROFILE: "1",
    WEBMAIL_INFOMANIAK_API: infomaniak,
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
          await fausse.arreter();
        } finally {
          await rm(dossier, { recursive: true, force: true });
        }
      },
    };
  } catch (erreur) {
    await processus.arreter();
    await fausse.arreter();
    await rm(dossier, { recursive: true, force: true });
    throw erreur;
  }
}

/**
 * Active les fonctions de l’instance : kDrive, et la connexion fédérée par le Dex du banc
 * quand il tourne. Rend leurs noms, pour les conditions du rapport.
 */
export async function activer(request, { base, jeton }) {
  const headers = { Authorization: `Bearer ${jeton}` };
  const regler = async (chemin, donnees) => {
    const reponse = await request.put(`${base}/api/admin/v1/${chemin}`, { headers, data: donnees });
    if (!reponse.ok()) throw new Error(`${chemin} : HTTP ${reponse.status()}`);
  };
  await regler("integrations", { kdrive: true });
  const fonctions = ["API Infomaniak (fausse)", "kDrive"];
  const emetteur = process.env.PLI_APS_DEX_ISSUER;
  if (emetteur) {
    await regler("federation", {
      emetteur,
      client: "pli",
      secret: "pli-dex-secret-fictif",
      libelle: "Dex de recette",
      retour: "http://127.0.0.1:8080/api/v1/federation/retour",
      creation: false,
    });
    fonctions.push("connexion fédérée (Dex)");
  }
  return [...fonctions, ...FONCTIONS_DES_BOITES];
}

/** Fonctions que chaque boîte rattachée active avant d’être mesurée. */
const FONCTIONS_DES_BOITES = ["modèle de lettre", "règles Infomaniak", "kDrive lié"];

/** Active, avec la session de la page, les fonctions avancées de la boîte rattachée. */
export async function activerBoite(page) {
  const api = (route) => new URL(`/api/v1/${route}`, page.url()).href;
  const { jeton, hebergement, drive } = INFOMANIAK;
  for (const [route, methode, donnees] of [
    ["templates", "post", { nom: "Relevé", objet: "Relevé du mois", texte: "Voici le relevé.", html: "" }],
    ["rules/access", "put", { token: jeton, mail_hosting_id: hebergement }],
    ["kdrive", "put", { token: jeton, drive_id: drive }],
  ]) {
    const reponse = await page.request[methode](api(route), { data: donnees });
    if (!reponse.ok()) throw new Error(`${route} : HTTP ${reponse.status()}`);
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
