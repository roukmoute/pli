import { createSignal } from "solid-js";

/** Ce que le navigateur dit de sa connexion (Network Information API). */
export interface Connexion {
  saveData?: boolean;
  effectiveType?: string;
}

const LENTS = ["slow-2g", "2g"];

/** Économie de données demandée ou réseau lent : rien ne se précharge. */
export function reseauContraint(
  connexion = (navigator as Navigator & { connection?: Connexion }).connection,
): boolean {
  return (
    connexion?.saveData === true ||
    LENTS.includes(String(connexion?.effectiveType))
  );
}

/** Appelle `action` quand le navigateur est au repos ; rend de quoi l’annuler. */
export function auRepos(action: () => void): () => void {
  if (typeof requestIdleCallback === "function") {
    const attente = requestIdleCallback(action, { timeout: 2000 });
    return () => cancelIdleCallback(attente);
  }
  const attente = setTimeout(action, 200);
  return () => clearTimeout(attente);
}

// Touches qui parcourent une page : celui qui les emploie lit au clavier.
const PARCOURS = new Set([
  "Tab",
  "Enter",
  " ",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "PageUp",
  "PageDown",
  "Home",
  "End",
]);

const [clavier, choisirClavier] = createSignal(false);

/** Le dernier geste dit comment on lit : au clavier ou au pointeur. */
export const lectureAuClavier = clavier;

document.addEventListener("keydown", (e) => {
  if (PARCOURS.has(e.key)) choisirClavier(true);
});
document.addEventListener("pointerdown", () => choisirClavier(false));
