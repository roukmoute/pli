// Gestes communs aux sondes de la carte « Partager un fichier par lien révocable » : la base
// de l’exemple, où une sonde fait expirer un lien, et l’ouverture d’un lien sans session.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

const base = process.env.PLI_BASE_RECETTE;
assert(base, "La recette prête sa base dans PLI_BASE_RECETTE.");

/** Exécute une requête SQL sur la base de l’exemple ; rend ses lignes, octets en hexadécimal. */
export function sql(requete, ...parametres) {
  const db = new DatabaseSync(base, { timeout: 10000 });
  try {
    return db
      .prepare(requete)
      .all(...parametres)
      .map((ligne) =>
        Object.values(ligne).map((valeur) =>
          valeur instanceof Uint8Array ? Buffer.from(valeur).toString("hex") : valeur,
        ),
      );
  } finally {
    db.close();
  }
}

/** Ouvre un lien sans session ni cookie : son statut, son corps et ses en-têtes. */
export async function ouvrirSansSession(url) {
  const reponse = await fetch(url, { redirect: "manual" });
  return {
    statut: reponse.status,
    octets: Buffer.from(await reponse.arrayBuffer()),
    entetes: reponse.headers,
  };
}
