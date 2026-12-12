// Gestes communs aux sondes des envois programmés : boîtes jetables et lettres reçues.
import { execFileSync } from "node:child_process";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./programmation.py", import.meta.url));
export const banc = (...args) =>
  execFileSync("python3", ["-B", script, ...args], { encoding: "utf8" }).trim();

/** Les lettres reçues par l’adresse, une fois qu’il y en a au moins `nombre`. */
export async function recues(adresse, nombre, delai = 20000) {
  const fin = Date.now() + delai;
  let lettres = [];
  while (Date.now() < fin) {
    lettres = JSON.parse(banc("recus", adresse));
    if (lettres.length >= nombre) return lettres;
    await pause(200);
  }
  throw new Error(`Lettres attendues : ${JSON.stringify(lettres)}`);
}
