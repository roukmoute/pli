// Un service neuf par parcours, branché directement sur le GreenMail du banc, avec le
// profil de test local. Les parcours y connectent des boîtes jetables du domaine de recette.
// Le navigateur passe par un relais HTTPS, comme en production : WebKit refuse sinon le
// cookie de session, marqué Secure, sur http://127.0.0.1.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { request as requeteHttp } from "node:http";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test as playwright } from "@playwright/test";
import { connecter } from "../bench/navigateur.mjs";
import { alice, binaire, demarrer, fausseApi, racine, secret } from "./banc.mjs";

export { expect };

/**
 * Entre dans la boîte ; une navigation coupée par la machine repart deux fois au plus. Une
 * boîte jetable a son adresse pour secret.
 */
export async function entrer(page, base, adresse, secret = adresse, options) {
  page.setDefaultNavigationTimeout(30_000);
  for (let essai = 0; ; essai += 1) {
    try {
      await connecter(page, base, adresse, secret, false, options);
      return;
    } catch (erreur) {
      const coupure = /ERR_NETWORK_CHANGED|chrome-error:\/\/chromewebdata|page\.goto: Timeout/.test(
        String(erreur),
      );
      if (essai === 2 || !coupure) throw erreur;
    }
  }
}

/** Certificat jetable de 127.0.0.1, valable un jour, que le navigateur accepte sans contrôle. */
function certificat(dossier) {
  const [cle, cert] = [join(dossier, "cle.pem"), join(dossier, "cert.pem")];
  execFileSync("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
    "-keyout", cle, "-out", cert, "-subj", "/CN=127.0.0.1",
    "-addext", "subjectAltName=IP:127.0.0.1",
  ], { stdio: "ignore" });
  return { key: readFileSync(cle), cert: readFileSync(cert) };
}

/** Relais HTTPS vers le service : chaque réponse passe au fil de l’eau, flux compris. */
async function relais(port, dossier) {
  const serveur = createServer(certificat(dossier), (entree, sortie) => {
    const amont = requeteHttp(
      { host: "127.0.0.1", port, method: entree.method, path: entree.url, headers: entree.headers },
      (reponse) => {
        sortie.writeHead(reponse.statusCode, reponse.headers);
        reponse.pipe(sortie);
      },
    );
    amont.on("error", () => sortie.destroy());
    entree.pipe(amont);
  });
  await new Promise((pret) => serveur.listen(0, "127.0.0.1", pret));
  return serveur;
}

export const test = playwright.extend({
  // Un parcours qui règle la redirection ou kDrive demande sa propre fausse API Infomaniak.
  infomaniak: [false, { option: true }],
  vierge: [false, { option: true }],
  instance: async ({ request, infomaniak, vierge }, utiliser) => {
    const dossier = await mkdtemp(join(tmpdir(), "pli-instance-"));
    const jeton = randomBytes(32).toString("hex");
    const fausse = infomaniak ? demarrer(fausseApi, []) : undefined;
    const api = fausse && (await fausse.ligne(/^http:\/\/127\.0\.0\.1:\d+$/))[0];
    const serveur = demarrer(binaire, [], {
      ...process.env,
      NO_COLOR: "1",
      WEBMAIL_LISTEN: "127.0.0.1:0",
      WEBMAIL_WEB_DIR: join(racine, "web/dist"),
      WEBMAIL_DATA_DIR: dossier,
      WEBMAIL_SECRET_KEY: vierge ? undefined : randomBytes(32).toString("hex"),
      WEBMAIL_ADMIN_TOKEN: vierge ? undefined : jeton,
      WEBMAIL_ALLOW_TEST_PROFILE: "1",
      ...(api && { WEBMAIL_INFOMANIAK_API: api }),
    });
    let tls;
    try {
      const port = Number((await serveur.ligne(/address=127\.0\.0\.1:(\d+)/))[1]);
      const direct = `http://127.0.0.1:${port}`;
      tls = await relais(port, dossier);
      const base = `https://127.0.0.1:${tls.address().port}`;
      if (vierge) {
        await utiliser({ base, direct });
        return;
      }
      const url = `${direct}/api/admin/v1/servers`;
      const headers = { Authorization: `Bearer ${jeton}` };
      const catalogue = await (await request.get(url, { headers })).json();
      const profil = catalogue.presets.find((p) => p.local_test);
      profil.imap.port = Number(process.env.PLI_BENCH_IMAPS_PORT);
      profil.smtp.port = Number(process.env.PLI_BENCH_SMTPS_PORT);
      const creation = await request.post(url, {
        headers,
        data: { profile: profil, credentials: { username: alice, password: secret } },
      });
      expect(creation.ok(), await creation.text()).toBe(true);
      await utiliser({ base, direct, jeton, infomaniak: api });
    } finally {
      tls?.closeAllConnections();
      tls?.close();
      await serveur.arreter();
      await fausse?.arreter();
      await rm(dossier, { recursive: true, force: true });
    }
  },
});

/** Fils d’INBOX d’un compte, lus par l’API avec la session donnée, une fois `nombre` présents. */
export async function fils(requete, base, nombre) {
  const api = (route) => new URL(`/api/v1${route}`, base).href;
  for (let essai = 0; essai < 200; essai += 1) {
    const { folders } = await (await requete.get(api("/folders"))).json();
    const reception = folders.find((d) => d.path === "INBOX");
    if (reception) {
      const page = await (await requete.get(api(`/folders/${reception.id}/messages`))).json();
      const lignes = [...page.nouveaux, ...page.deja_vus];
      if (lignes.length >= nombre) return lignes;
    }
    await new Promise((fin) => setTimeout(fin, 150));
  }
  throw new Error(`INBOX n’a pas ses ${nombre} fils.`);
}
