import { createSignal } from "solid-js";
import { ApiError, request } from "./api";
import { dossiersRecus, lireArborescence, visibles } from "./pages-api";
import { ressource } from "./ressource";
import type { Dossier } from "./vues";

/** Changement demandé pour un dossier personnel. */
export type Changement =
  | { action: "renommer"; nom: string }
  | { action: "deplacer"; parent: number | null }
  | { action: "masquer" | "afficher" };

/** Crée le dossier sous ce parent, ou à la racine de la boîte. Rend la liste à jour. */
export async function creerDossier(
  nom: string,
  parent: number | null,
): Promise<Dossier[]> {
  const reponse = await request("/folders", "POST", { nom, parent });
  return dossiersRecus(await reponse.json());
}

/** Renomme, déplace, masque ou réaffiche le dossier. Rend la liste à jour. */
export async function modifierDossier(
  dossier: number,
  changement: Changement,
): Promise<Dossier[]> {
  const reponse = await request(`/folders/${dossier}`, "PATCH", changement);
  return dossiersRecus(await reponse.json());
}

// Chemin du parent, puis nom du dossier. Un dossier de la racine n’a pas de parent.
function couper(dossier: Dossier): [parent: string | undefined, nom: string] {
  const { path, delimiter } = dossier;
  if (!delimiter || !path.includes(delimiter)) return [undefined, path];
  const fin = path.lastIndexOf(delimiter);
  return [path.slice(0, fin), path.slice(fin + delimiter.length)];
}

/** Nom du dossier, sans le chemin de ses parents. */
export function nomCourt(dossier: Dossier) {
  return couper(dossier)[1];
}

/** Dossier qui contient celui-ci. Un dossier de la racine n’en a pas. */
export function parentDe(tous: Dossier[], dossier: Dossier) {
  const [parent] = couper(dossier);
  return tous.find((autre) => autre.path === parent);
}

/** Vrai pour ce dossier et pour chacun de ses sous-dossiers. */
function contient(dossier: Dossier, autre: Dossier) {
  return (
    autre.id === dossier.id ||
    (dossier.delimiter !== null &&
      autre.path.startsWith(dossier.path + dossier.delimiter))
  );
}

/**
 * Dossiers sous lesquels en ranger un autre : ceux dont la messagerie sépare les
 * sous-dossiers. Un dossier ne se range ni sous lui-même ni sous l’un des siens.
 */
export function parentsPossibles(tous: Dossier[], dossier?: Dossier) {
  return tous.filter(
    (autre) =>
      autre.delimiter !== null && !(dossier && contient(dossier, autre)),
  );
}

type Catalogue = Pick<ReturnType<typeof ressource<Dossier[]>>, "corriger">;

const messagerie = {
  lire: lireArborescence,
  creer: creerDossier,
  modifier: modifierDossier,
};

/**
 * Arborescence entière du compte, dossiers masqués compris. Chaque changement confirmé
 * met à jour d’un même geste cette liste et le catalogue que montrent le menu et les
 * choix de classement.
 */
export function creerArborescence(catalogue: Catalogue, api = messagerie) {
  const tous = ressource(api.lire);
  // Code du refus du dernier changement, ou « panne » quand la réponse n’est pas venue.
  const [echec, signaler] = createSignal<string>();
  const [enCours, occuper] = createSignal(false);
  // Un changement à la fois : un second geste attend la fin du premier.
  let occupe = false;

  async function appliquer(changement: () => Promise<Dossier[]>) {
    if (occupe) return false;
    occupe = true;
    signaler(undefined);
    occuper(true);
    try {
      const liste = await changement();
      tous.corriger(() => liste, liste);
      const affiches = visibles(liste);
      catalogue.corriger(() => affiches, affiches);
      return true;
    } catch (erreur) {
      signaler(erreur instanceof ApiError ? erreur.code : "panne");
      return false;
    } finally {
      occupe = false;
      occuper(false);
    }
  }

  return {
    etat: tous.etat,
    /** Relit la liste entière : elle a pu changer depuis une autre messagerie. */
    charger: tous.recharger,
    echec,
    enCours,
    oublier: () => signaler(undefined),
    creer: (nom: string, parent: number | null) =>
      appliquer(() => api.creer(nom, parent)),
    modifier: (dossier: number, changement: Changement) =>
      appliquer(() => api.modifier(dossier, changement)),
  };
}
export type Arborescence = ReturnType<typeof creerArborescence>;
