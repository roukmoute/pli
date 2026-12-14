// Recette de la carte « Tester l’isolation entre comptes et la compatibilité ». Deux comptes
// aux UID identiques se connectent, chacun dans son propre contexte de navigateur, donc avec
// son propre cookie. Le second se donne une ressource de chaque sorte, que le premier
// demande ensuite avec sa propre session.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { entrer, importer, lire as contenuMesFichiers, mesFichiers } from "./mes-fichiers-commun.mjs";
import { ouvrirNavigateur } from "./navigateur.mjs";
import { attendreRapports } from "./recherche-outils.mjs";

const outil = fileURLToPath(new URL("./isolation.py", import.meta.url));
export const banc = (...args) =>
  execFileSync("python3", ["-B", outil, ...args], { encoding: "utf8" }).trim();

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

/** Les appels à l’API d’un compte, avec le cookie de sa page. */
export function appels(page, base) {
  const url = (route) => new URL(`/api/v1${route}`, base).href;
  return {
    url,
    async lire(route) {
      const reponse = await page.request.get(url(route));
      assert.equal(reponse.status(), 200, `${route} : ${await reponse.text()}`);
      return reponse.json();
    },
  };
}

/**
 * Ouvre un compte et relève une ressource de chaque sorte : sa Réception, le fil et la
 * lettre de l’acte, la pièce de l’acte, un brouillon et un fichier de « Mes fichiers ».
 */
export async function ouvrirCompte(navigateur, base, compte) {
  const page = await entrer(navigateur, base, compte.adresse);
  const { url, lire } = appels(page, base);
  const { account_id: id } = await lire("/session");
  const { folders } = await attendre(
    () => lire("/folders"),
    (l) => l.folders.some((d) => d.path === "INBOX"),
  );
  const reception = folders.find((d) => d.path === "INBOX").id;
  const lignes = await attendre(
    async () => {
      const p = await lire(`/folders/${reception}/messages`);
      return [...p.nouveaux, ...p.deja_vus];
    },
    (l) => l.length === 2,
  );
  const acte = lignes.find((f) => f.objet.startsWith("Acte "));
  const [lettre] = await lire(`/threads/${encodeURIComponent(acte.id)}`);
  // Le corps se lit chez l’hébergeur à la première demande : il peut se faire attendre.
  const { contenu } = await attendre(
    () => lire(`/messages/${encodeURIComponent(lettre.id)}`),
    (c) => Boolean(c.contenu),
  );
  const partie = contenu.pieces.find((p) => p.nom === "acte.bin").partie;
  await attendreRapports(page, base, compte.mot, 2);

  const brouillon = randomUUID();
  const depot = await page.request.put(url(`/drafts/${brouillon}`), {
    data: {
      version_attendue: 0,
      objet: `Brouillon ${compte.mot}`,
      texte: compte.mot,
      html: `<p>${compte.mot}</p>`,
      destinataires: { to: [], cc: [], bcc: [] },
    },
  });
  assert.equal(depot.status(), 200, await depot.text());

  await mesFichiers(page, base);
  await importer(page, [
    { name: "registre.txt", mimeType: "text/plain", buffer: Buffer.from(`Registre ${compte.mot}`) },
  ]);
  const fichier = (await contenuMesFichiers(page, base)).entrees.find(
    (e) => e.nom === "registre.txt",
  ).id;
  return { page, id, reception, fil: acte.id, lettre: lettre.id, partie, brouillon, fichier, mot: compte.mot };
}

/** Ouvre les deux comptes aux UID identiques, puis rend la main à `parcours`. */
export async function deuxComptes(base, parcours) {
  const { premier, second } = JSON.parse(banc("boites"));
  const navigateur = await ouvrirNavigateur();
  try {
    const a = await ouvrirCompte(navigateur, base, premier);
    const b = await ouvrirCompte(navigateur, base, second);
    // Les deux Réceptions portent les mêmes UID : seul le compte les distingue.
    assert.equal(a.reception === b.reception, false);
    console.log(JSON.stringify(await parcours(a, b, { premier, second })));
  } finally {
    await navigateur.close();
  }
}

/**
 * Chaque sorte d’accès aux ressources de `b`, demandée par la page de `a`, avec les en-têtes
 * donnés. Rend le code HTTP de chaque demande, et pour la recherche le nombre de lettres
 * de `b` trouvées.
 */
export async function demander(a, b, base, entetes = {}) {
  const { url } = appels(a.page, base);
  const options = { headers: entetes, failOnStatusCode: false, maxRedirects: 0 };
  const code = async (methode, route, data) => {
    try {
      return (await a.page.request.fetch(url(route), { ...options, method: methode, data, timeout: 8000 })).status();
    } catch (e) {
      // Un flux d’événements accepté ne se termine jamais : la demande expire.
      if (/Timeout/.test(e.message)) return 200;
      throw e;
    }
  };
  const lettre = encodeURIComponent(b.lettre);
  const recherche = await a.page.request.get(
    url(`/search?${new URLSearchParams({ requete: b.mot, perimetre: "tout" })}`),
    options,
  );
  return {
    liste: await code("GET", `/folders/${b.reception}/messages`),
    message: await code("GET", `/messages/${lettre}`),
    piece: await code("GET", `/messages/${lettre}/parts/${encodeURIComponent(b.partie)}`),
    eml: await code("GET", `/messages/${lettre}/eml`),
    recherche: recherche.ok() ? (await recherche.json()).resultats.length : recherche.status(),
    lien: await code("GET", `/threads/${encodeURIComponent(b.fil)}`),
    flux: await code("GET", `/events?compte=${b.id}`),
    brouillon: await code("GET", `/drafts/${b.brouillon}`),
    fichier: await code("POST", `/files/${b.fichier}/links`, { jours: 7 }),
    // Les règles vivent chez l’hébergeur, sur la boîte : seul son compte les désigne.
    regle: await code("GET", entetes["X-Pli-Compte"] ? "/rules" : `/rules?compte=${b.id}`),
    telechargement: await code("GET", `/files/${b.fichier}/content`),
  };
}
