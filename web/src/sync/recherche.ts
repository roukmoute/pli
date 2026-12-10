import { createSignal } from "solid-js";
import { getJson } from "./api";
import { vueDuChemin } from "./piles";
import type { Vue } from "./vues";

/** Périmètre d’une recherche : une vue, un dossier ou les lettres retenues par le tri. */
export type Perimetre = Vue | "tri";

/** Fil trouvé, montré par sa lettre la plus récente qui correspond. */
export interface Resultat {
  fil: string;
  message: string;
  objet: string;
  expediteur: { nom: string | null; adresse: string | null };
  extrait: string;
  date: number;
  non_lu: boolean;
  /** Lettres du fil qui correspondent dans ce périmètre. */
  trouvees: number;
  /** Décision du tri qui retient la lettre hors des listes. */
  tri?: "en_attente" | "refuse";
}

export interface Couverture {
  import_en_cours: boolean;
  /** Lettres du périmètre connues de Pli. */
  lettres: number;
  /** Lettres du périmètre dont le texte est indexé. */
  textes: number;
}

export interface PageRecherche {
  compte: number;
  requete: string;
  perimetre: string;
  inclure_tri: boolean;
  resultats: Resultat[];
  curseur_suivant: string | null;
  couverture: Couverture;
}

export interface Demande {
  requete: string;
  perimetre: Perimetre;
  /** Ajoute les lettres des expéditeurs en attente ou refusés. */
  tri: boolean;
  /** Sans taille, le serveur applique la sienne. */
  taille?: number;
}

const PERIMETRES = new Set<string>([
  "reception",
  "flux",
  "justificatifs",
  "favoris",
  "repondre_plus_tard",
  "de_cote",
  "tri",
]);

/** Valeur reconnue par le serveur comme périmètre de recherche. */
export function estPerimetre(valeur: string): valeur is Perimetre {
  return PERIMETRES.has(valeur) || /^dossier\/[1-9]\d*$/.test(valeur);
}

/**
 * Périmètre d’une recherche lancée depuis cet écran : la vue ou le dossier affiché,
 * la vue d’où vient le fil ouvert, le tri depuis ses écrans, celui des résultats
 * affichés. La Réception sinon.
 */
export function perimetreDe(
  chemin: string,
  origine?: Vue,
  parametres = "",
): Perimetre {
  if (chemin.startsWith("/fil/")) return origine || "reception";
  if (chemin === "/nouveaux-expediteurs" || chemin === "/historique-du-tri")
    return "tri";
  const vue =
    chemin === "/recherche"
      ? new URLSearchParams(parametres).get("perimetre") || ""
      : vueDuChemin(chemin);
  return estPerimetre(vue) ? vue : "reception";
}

/** Une saisie se cherche dès qu’elle contient une lettre ou un chiffre. */
export function cherchable(saisie: string) {
  return /[\p{L}\p{N}]/u.test(saisie);
}

/** Page de tous les résultats d’une recherche. */
export function cheminDesResultats(demande: Demande) {
  const parametres = new URLSearchParams({
    requete: demande.requete,
    perimetre: demande.perimetre,
  });
  if (demande.tri) parametres.set("tri", "1");
  return `/recherche?${parametres}`;
}

/** Recherche décrite par l’adresse de sa page, si elle peut partir. */
export function demandeDesResultats(adresse: string): Demande | undefined {
  const parametres = new URLSearchParams(adresse);
  const requete = (parametres.get("requete") || "").trim();
  const perimetre = parametres.get("perimetre") || "";
  if (!cherchable(requete) || !estPerimetre(perimetre)) return undefined;
  return { requete, perimetre, tri: parametres.get("tri") === "1" };
}

/**
 * Lettre précise d’un résultat dans son fil. Une lettre retenue par le tri se
 * retrouve dans son écran : les nouveaux expéditeurs ou l’historique.
 */
export function cheminDuResultat(resultat: Resultat) {
  if (resultat.tri === "en_attente") return "/nouveaux-expediteurs";
  if (resultat.tri === "refuse") return "/historique-du-tri";
  const fil = encodeURIComponent(resultat.fil);
  return `/fil/${fil}/message/${encodeURIComponent(resultat.message)}`;
}

/** Une page de résultats. Une réponse qui ne correspond pas à la demande est refusée. */
export function lireRecherche(
  demande: Demande,
  curseur?: string,
): Promise<PageRecherche> {
  const parametres = new URLSearchParams({
    requete: demande.requete,
    perimetre: demande.perimetre,
  });
  if (demande.tri) parametres.set("inclure_tri", "1");
  if (demande.taille) parametres.set("taille", String(demande.taille));
  if (curseur) parametres.set("curseur", curseur);
  return getJson(`/search?${parametres}`, (corps) => {
    const page = corps as PageRecherche | null;
    if (
      page?.requete !== demande.requete ||
      page.perimetre !== demande.perimetre ||
      page.inclure_tri !== demande.tri ||
      !Array.isArray(page.resultats) ||
      typeof page.couverture?.import_en_cours !== "boolean"
    ) {
      throw new Error(
        "Les résultats reçus ne répondent pas à cette recherche.",
      );
    }
    return page;
  });
}

export type EtatRecherche =
  | { statut: "vide" }
  | { statut: "chargement" | "erreur"; demande: Demande }
  | {
      statut: "pret";
      demande: Demande;
      page: PageRecherche;
      /** Chargement de la page suivante. */
      suite: "attente" | "en_cours" | "echec";
    };

/**
 * Recherche affichée. Chaque demande porte son propre numéro, un jeton unique : la
 * réponse d’une demande dépassée, arrivée en retard, n’écrase jamais les résultats
 * courants.
 */
export function creerRecherche(lire = lireRecherche) {
  let courant: EtatRecherche = { statut: "vide" };
  const [etat, publier] = createSignal<EtatRecherche>(courant);
  let derniere = Symbol("recherche");
  function ecrire(nouveau: EtatRecherche) {
    courant = nouveau;
    publier(nouveau);
  }
  async function chercher(demande: Demande) {
    const mienne = Symbol("recherche");
    derniere = mienne;
    ecrire({ statut: "chargement", demande });
    try {
      const page = await lire(demande);
      if (mienne === derniere)
        ecrire({ statut: "pret", demande, page, suite: "attente" });
    } catch {
      if (mienne === derniere) ecrire({ statut: "erreur", demande });
    }
  }
  async function suite() {
    const avant = courant;
    if (avant.statut !== "pret" || avant.suite === "en_cours") return;
    const curseur = avant.page.curseur_suivant;
    if (!curseur) return;
    const mienne = derniere;
    ecrire({ ...avant, suite: "en_cours" });
    try {
      const page = await lire(avant.demande, curseur);
      const resultats = [...avant.page.resultats, ...page.resultats];
      if (mienne === derniere)
        ecrire({ ...avant, page: { ...page, resultats }, suite: "attente" });
    } catch {
      if (mienne === derniere) ecrire({ ...avant, suite: "echec" });
    }
  }
  function effacer() {
    derniere = Symbol("recherche");
    ecrire({ statut: "vide" });
  }
  return { etat, chercher, suite, effacer };
}

export type Recherche = ReturnType<typeof creerRecherche>;
