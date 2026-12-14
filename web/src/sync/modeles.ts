import { request } from "./api";
import { ressource } from "./ressource";

/** Un modèle de rédaction du compte : son HTML est déjà assaini par le serveur. */
export interface Modele {
  id: string;
  nom: string;
  objet: string;
  texte: string;
  html: string;
  modifie: number;
}

/** Ce qu’un modèle contient, à enregistrer. */
export type ContenuModele = Pick<Modele, "nom" | "objet" | "texte" | "html">;

function estModele(valeur: unknown): valeur is Modele {
  const m = valeur as Modele | null;
  return (
    typeof m?.id === "string" &&
    typeof m.nom === "string" &&
    typeof m.objet === "string" &&
    typeof m.texte === "string" &&
    typeof m.html === "string"
  );
}

/** Les modèles du compte, par nom. */
export async function lireModeles(): Promise<Modele[]> {
  const corps = (await (await request("/templates")).json()) as {
    modeles?: unknown;
  } | null;
  if (!Array.isArray(corps?.modeles) || !corps.modeles.every(estModele))
    throw new Error("Réponse des modèles inattendue.");
  return corps.modeles;
}

export async function creerModele(contenu: ContenuModele): Promise<Modele> {
  return (await request("/templates", "POST", contenu)).json();
}

export async function modifierModele(
  id: string,
  contenu: ContenuModele,
): Promise<Modele> {
  return (
    await request(`/templates/${encodeURIComponent(id)}`, "PUT", contenu)
  ).json();
}

export async function supprimerModele(id: string): Promise<void> {
  await request(`/templates/${encodeURIComponent(id)}`, "DELETE");
}

/** Accès aux modèles, remplaçable dans les tests. */
export const modeles = {
  lire: lireModeles,
  creer: creerModele,
  modifier: modifierModele,
  supprimer: supprimerModele,
};

/**
 * Modèles du compte, lus une fois à l’ouverture de la rédaction ou des réglages, sans
 * retarder leur premier affichage, puis tenus à jour par chaque enregistrement.
 */
export function creerModeles(acces = modeles) {
  const source = ressource<Modele[]>(() => acces.lire());
  const remplacer = (liste: Modele[]) => source.corriger(() => liste, liste);
  return {
    etat: source.etat,
    charger: source.charger,
    valeur: source.valeur,
    async creer(contenu: ContenuModele) {
      const cree = await acces.creer(contenu);
      remplacer(trier([...(source.valeur() ?? []), cree]));
      return cree;
    },
    async modifier(id: string, contenu: ContenuModele) {
      const modifie = await acces.modifier(id, contenu);
      remplacer(
        trier((source.valeur() ?? []).map((m) => (m.id === id ? modifie : m))),
      );
      return modifie;
    },
    async supprimer(id: string) {
      await acces.supprimer(id);
      remplacer((source.valeur() ?? []).filter((m) => m.id !== id));
    },
  };
}
export type Modeles = ReturnType<typeof creerModeles>;

const ordre = new Intl.Collator("fr", { sensitivity: "base" });

/** Par nom, sans tenir compte de la casse ni des accents, comme le serveur les rend. */
function trier(liste: Modele[]) {
  return [...liste].sort((a, b) => ordre.compare(a.nom, b.nom));
}
