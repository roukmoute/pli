// Gestes communs aux sondes de l’administration et de l’exploitation.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const chemin = (nom) => fileURLToPath(new URL(nom, import.meta.url));
// Jeton d’administration et identifiants fictifs du seul service de recette.
export const JETON = "jeton-fictif-acceptation";
const TEMOIN = { username: "alice@recette.test", password: "alice-test" };

const fixture = (...args) =>
  execFileSync("python3", ["-B", chemin("./exploitation.py"), ...args], {
    encoding: "utf8",
  });
/** Boîte jetable qui a reçu `nombre` lettres : son adresse et leurs objets. */
export const preparer = (nombre) =>
  JSON.parse(fixture("preparer", String(nombre)));
export const livrer = (adresse, objet) => fixture("livrer", adresse, objet);

export async function attendre(lire, accepte, delai = 30000) {
  const fin = Date.now() + delai;
  let valeur;
  do {
    valeur = await lire();
    if (accepte(valeur)) return valeur;
    await pause(150);
  } while (Date.now() < fin);
  throw new Error(`Résultat attendu : ${JSON.stringify(valeur)}`);
}

/** API d’administration, par le jeton de recette. */
export function administration(page, base) {
  const url = (route) => new URL(`/api/admin/v1${route}`, base).href;
  const headers = { Authorization: `Bearer ${JETON}` };
  return {
    lire: (route) => page.request.get(url(route), { headers }),
    async json(route) {
      const reponse = await page.request.get(url(route), { headers });
      assert.equal(reponse.status(), 200, await reponse.text());
      return reponse.json();
    },
    ecrire: (methode, route, data) =>
      page.request.fetch(url(route), { method: methode, headers, data }),
  };
}

/** Fait passer l’IMAP du profil en service par le port donné, sans toucher au reste. */
export async function repointerImap(admin, port) {
  const { servers } = await admin.json("/servers");
  const { id, ...profil } = servers.find((s) => s.active);
  const bascule = await admin.ecrire("PUT", `/servers/${id}`, {
    profile: { ...profil, imap: { ...profil.imap, port: Number(port) } },
    credentials: TEMOIN,
  });
  assert.equal(bascule.status(), 200, await bascule.text());
}

/** Relais IMAP qu’un ordre met en pause ou fait reprendre. */
export async function relaisImap() {
  const processus = spawn("python3", ["-B", chemin("./relais_pause.py")], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  const lignes = createInterface({ input: processus.stdout });
  const [port] = await once(lignes, "line");
  return {
    port,
    async ordre(ordre) {
      processus.stdin.write(`${ordre}\n`);
      const [reponse] = await once(lignes, "line");
      assert.equal(reponse, `ok ${ordre}`);
    },
    arreter: () => processus.kill(),
  };
}

/** Ouvre la page d’administration avec le jeton de recette. */
export async function ouvrirAdministration(page, base) {
  await page.goto(new URL("/admin", base).href);
  await page.getByLabel("Jeton d’administration").fill(JETON);
  await page.getByRole("button", { name: "Ouvrir l’administration" }).click();
  await page.getByRole("heading", { name: "Serveurs de messagerie" }).waitFor();
}
