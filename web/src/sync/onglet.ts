import type { Repere } from "./vues";

const BOITE = "pli.boite.onglet";
let portee: number | undefined;

function lire(cle: string): string | undefined {
  try {
    return sessionStorage.getItem(cle) ?? undefined;
  } catch {
    return;
  }
}
function ecrire(cle: string, valeur?: string) {
  try {
    if (valeur === undefined) sessionStorage.removeItem(cle);
    else sessionStorage.setItem(cle, valeur);
  } catch {
    /* La navigation fonctionne aussi en mémoire privée. */
  }
}

/** Une requête retardée garde la boîte de son document jusqu’à la navigation. */
export function compteCourant() {
  return portee;
}
export function confirmerBoite(id?: number) {
  portee = id;
  ecrire(BOITE, id?.toString());
}
export function boiteDemandee() {
  const id = Number(
    new URL(location.href).searchParams.get("boite") ?? lire(BOITE),
  );
  return Number.isSafeInteger(id) && id > 0 ? id : undefined;
}
export function lienCompte(url: string, parametre = "compte") {
  return portee ? `${url}?${parametre}=${portee}` : url;
}

const reperes = new Map<string, string>();
export const RETRAIT = "pli.retrait";
const position = (id: number) => `pli.position.${id}`;
export function memoriserPage(id: number) {
  for (const [cle, valeur] of reperes)
    if (cle.startsWith(`${position(id)}.`)) ecrire(cle, valeur);
  const etat = { chemin: location.pathname, retour: history.state?.retour };
  ecrire(position(id), JSON.stringify(etat));
}
export function pagePrecedente(id: number): {
  chemin: string;
  retour?: string;
} {
  try {
    const p = JSON.parse(lire(position(id)) ?? "null");
    if (
      p &&
      /^\/(?:reception|flux|justificatifs|favoris|repondre-plus-tard|de-cote|nouveaux-expediteurs|historique-du-tri|dossier\/\d+|fil\/[^/?#]+(?:\/message\/[^/?#]+)?|ecrire(?:\/[^/?#]+)?|brouillons)$/.test(
        p.chemin,
      )
    )
      return p;
  } catch {
    /* Une ancienne position peut être illisible. */
  }
  return { chemin: "/reception" };
}
export function allerDansBoite(id: number) {
  const page = pagePrecedente(id);
  ecrire(BOITE, String(id));
  location.replace(`${page.chemin}?boite=${id}`);
}
export function marquerRepere(id: number, vue: string, repere: Repere) {
  const cle = `${position(id)}.${vue}`;
  reperes.set(cle, JSON.stringify(repere));
  if (lire(position(id))) ecrire(cle, JSON.stringify(repere));
}
export function repereOnglet(id: number, vue: string): Repere | undefined {
  try {
    return JSON.parse(lire(`${position(id)}.${vue}`) ?? "null") ?? undefined;
  } catch {
    return;
  }
}
export function annoncerRetrait(id: number) {
  try {
    localStorage.setItem(RETRAIT, String(id));
    localStorage.removeItem(RETRAIT);
  } catch {
    /* Appareil privé. */
  }
}
export function effacerPosition(id?: number) {
  for (const cle of reperes.keys())
    if (id === undefined || cle.startsWith(`${position(id)}.`))
      reperes.delete(cle);
  try {
    for (const cle of Object.keys(sessionStorage)) {
      const toutes = id === undefined;
      if (
        (toutes
          ? cle.startsWith("pli.position.")
          : cle === position(id) || cle.startsWith(`${position(id)}.`)) ||
        (toutes
          ? cle.startsWith("pli.envoi.")
          : cle.startsWith(`pli.envoi.${id}.`)) ||
        (cle.startsWith("pli.redaction.operations.") &&
          (toutes || cle.split(".")[4] === String(id)))
      )
        ecrire(cle);
    }
  } catch {
    /* Le navigateur a déjà fermé le stockage. */
  }
}
