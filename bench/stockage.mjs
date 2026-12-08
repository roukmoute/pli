// Outils communs des sondes du stockage local : boîte de recette, quota simulé,
// lecture de la base IndexedDB du webmail.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const outil = (nom) => fileURLToPath(new URL(nom, import.meta.url));

/** Boîte jetable : cinq lettres lourdes, un fil de deux lettres et ses Brouillons. */
export function preparerBoite() {
  return execFileSync("python3", ["-B", outil("./stockage.py"), "--preparer"], {
    encoding: "utf8",
  }).trim();
}

/** Lettres du dossier Brouillons, relevées en IMAP sans passer par le webmail. */
export function brouillonsDeposes(adresse) {
  return JSON.parse(
    execFileSync("python3", ["-B", outil("./brouillons.py"), adresse], {
      encoding: "utf8",
    }),
  );
}

/**
 * Script d’initialisation de la page. Le navigateur annonce le quota demandé, et chaque
 * écriture IndexedDB échoue faute de place dès que la page passe `pliStockagePlein` à vrai.
 */
export function simulerStockage({ quota }) {
  if (quota)
    Object.defineProperty(StorageManager.prototype, "estimate", {
      configurable: true,
      value: async () => ({ usage: 0, quota }),
    });
  const ecrire = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (...valeurs) {
    if (window.pliStockagePlein)
      throw new DOMException("Stockage plein en recette.", "QuotaExceededError");
    return ecrire.apply(this, valeurs);
  };
}

/** Lignes de la base du webmail, sans la créer quand elle n’existe pas. */
export function lignes(page) {
  return page.evaluate(async () => {
    const bases = await indexedDB.databases();
    if (!bases.some((b) => b.name === "pli-courrier")) return [];
    const db = await new Promise((ouverte, refus) => {
      const demande = indexedDB.open("pli-courrier");
      demande.onsuccess = () => ouverte(demande.result);
      demande.onerror = () => refus(demande.error);
    });
    try {
      return await new Promise((lues, refus) => {
        const q = db.transaction("lectures").objectStore("lectures").getAll();
        q.onsuccess = () =>
          lues(
            q.result.map((l) => ({
              groupe: l.groupe,
              texte: JSON.stringify(l.valeur),
            })),
          );
        q.onerror = () => refus(q.error);
      });
    } finally {
      db.close();
    }
  });
}

/** Attend qu’une condition sur la base du webmail devienne vraie. */
export async function attendreLignes(page, condition, delai = 10000) {
  const fin = Date.now() + delai;
  do {
    if (condition(await lignes(page))) return;
    await new Promise((suite) => setTimeout(suite, 100));
  } while (Date.now() < fin);
  throw new Error("La base locale n’a pas atteint l’état attendu.");
}
