import { createSignal } from "solid-js";
import { requeteDe } from "./api";
import { vueDuChemin } from "./piles";
import type { BoiteLiee } from "./session";
import type { Vue } from "./vues";

/**
 * Périmètre d’une recherche : une vue, un dossier, tous les dossiers du compte ou les
 * lettres retenues par le tri.
 */
export type Perimetre = Vue | "tri" | "tout";

/** Une boîte n’a pu compléter son index par IMAP. Les résultats des autres
 * restent consultables, mais on ne peut pas garantir la sélection entière. */
export function reunionPartielle(page: PageRecherche) {
  return Boolean(page.reunion && page.en_ligne === "indisponible");
}

/** Champs du panneau avancé, chacun cherché dans sa partie des lettres. */
export const CHAMPS = [
  "expediteur",
  "destinataire",
  "objet",
  "texte",
  "piece",
  "aussi",
  "sans",
  "expression",
] as const;
export type Champ = (typeof CHAMPS)[number];

/** Critères du panneau avancé. Les jours se notent AAAA-MM-JJ et s’incluent. */
export type Filtres = Partial<Record<Champ, string>> & {
  /** Seulement les lettres avec une pièce. */
  pieces?: boolean;
  depuis?: string;
  jusqua?: string;
};

/** Critères tels que le serveur les rappelle : les jours y deviennent des bornes. */
export type FiltresRappeles = Partial<Record<Champ, string | null>> & {
  pieces: boolean;
  /** Début du premier jour, en secondes. */
  depuis: number | null;
  /** Début du lendemain du dernier jour, en secondes. */
  avant: number | null;
};

/** Fil trouvé, montré par sa lettre la plus récente qui correspond. */
export interface Resultat {
  /** En vue réunie, fil est une clé de sélection, distincte du chemin dans la boîte. */
  source?: { boite: BoiteLiee; original: string };
  fil: string;
  message: string;
  objet: string;
  expediteur: { nom: string | null; adresse: string | null };
  extrait: string;
  distant?: boolean;
  date: number;
  non_lu: boolean;
  /** Lettres du fil qui correspondent dans ce périmètre. */
  trouvees: number;
  /** Décision du tri qui retient la lettre hors des listes. */
  tri?: "en_attente" | "refuse";
  /** Dossier de la lettre montrée. */
  dossier: number;
}

export interface Couverture {
  import_en_cours: boolean;
  /** Lettres du périmètre connues de Pli. */
  lettres: number;
  /** Lettres du périmètre dont le texte est indexé. */
  textes: number;
}

export interface PageRecherche {
  /** Les pages suivantes et la sélection complète gardent les mêmes boîtes. */
  reunion?: { boites: BoiteLiee[]; lire: typeof lireRecherche };
  compte: number;
  requete: string;
  perimetre: string;
  sous_dossiers: boolean;
  inclure_tri: boolean;
  filtres: FiltresRappeles;
  /** Issue de la recherche sur la messagerie, quand elle est demandée. */
  en_ligne: "complete" | "indisponible" | null;
  resultats: Resultat[];
  /** Identifiants des fils trouvés sur toutes les pages, sur demande explicite. */
  selection?: string[];
  curseur_suivant: string | null;
  couverture: Couverture;
}

export interface Demande {
  /** Portée de l’onglet, jamais dictée par l’URL. */
  reunie?: boolean;
  requete: string;
  perimetre: Perimetre;
  /** Étend un dossier à ses sous-dossiers. */
  sousDossiers?: boolean;
  /** Ajoute les lettres des expéditeurs en attente ou refusés. */
  tri: boolean;
  filtres?: Filtres;
  /** Complète l’index par une recherche sur la messagerie. */
  enLigne?: boolean;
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
  "tout",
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

const JOUR = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Minuit, heure locale, du jour AAAA-MM-JJ décalé de `decalage` jours, en secondes. Un
 * jour qui n’existe pas n’en donne aucun : `Date` le reporterait sur un autre mois.
 */
function minuit(jour: string | undefined, decalage: number) {
  const parties = JOUR.exec(jour || "");
  if (!parties) return undefined;
  const [annee, mois, quantieme] = parties.slice(1).map(Number);
  const date = new Date(annee, mois - 1, quantieme);
  if (date.getMonth() !== mois - 1) return undefined;
  date.setDate(quantieme + decalage);
  return Math.floor(date.getTime() / 1000);
}

/** Un jour valide, au format des champs de date. */
export function estJour(jour: string) {
  return minuit(jour, 0) !== undefined;
}

/** Une recherche part dès qu’un champ porte un mot ; sa saisie libre peut être vide. */
export function aDesMots(demande: Demande) {
  const filtres = demande.filtres || {};
  return (
    cherchable(demande.requete) ||
    CHAMPS.some((champ) => champ !== "sans" && cherchable(filtres[champ] || ""))
  );
}

/** Critères saisis dans une adresse ou un formulaire, sans les champs vides ou invalides. */
export function lireFiltres(lire: (cle: string) => string | null): Filtres {
  const filtres: Filtres = {};
  for (const champ of CHAMPS) {
    const valeur = (lire(champ) || "").trim();
    if (cherchable(valeur)) filtres[champ] = valeur;
  }
  if (lire("pieces") === "1") filtres.pieces = true;
  for (const borne of ["depuis", "jusqua"] as const) {
    const jour = lire(borne) || "";
    if (estJour(jour)) filtres[borne] = jour;
  }
  return filtres;
}

/** Page de tous les résultats d’une recherche. */
export function cheminDesResultats(demande: Demande) {
  const parametres = new URLSearchParams({
    requete: demande.requete,
    perimetre: demande.perimetre,
  });
  if (demande.sousDossiers) parametres.set("sous_dossiers", "1");
  if (demande.tri) parametres.set("tri", "1");
  const filtres = demande.filtres || {};
  for (const champ of CHAMPS) {
    const valeur = filtres[champ];
    if (valeur) parametres.set(champ, valeur);
  }
  if (filtres.pieces) parametres.set("pieces", "1");
  if (filtres.depuis) parametres.set("depuis", filtres.depuis);
  if (filtres.jusqua) parametres.set("jusqua", filtres.jusqua);
  if (demande.enLigne) parametres.set("en_ligne", "1");
  return `/recherche?${parametres}`;
}

/** La barre et les filtres restent utilisables après le retrait du dernier mot. */
export function saisieDesResultats(adresse: string): Demande | undefined {
  const parametres = new URLSearchParams(adresse);
  const requete = (parametres.get("requete") || "").trim();
  const perimetre = parametres.get("perimetre") || "";
  // Une saisie libre sans mot cherchable ferait refuser toute la recherche.
  if (!estPerimetre(perimetre) || (requete !== "" && !cherchable(requete)))
    return undefined;
  return {
    requete,
    perimetre,
    sousDossiers:
      perimetre.startsWith("dossier/") &&
      parametres.get("sous_dossiers") === "1",
    tri: parametres.get("tri") === "1",
    filtres: lireFiltres((cle) => parametres.get(cle)),
    enLigne: parametres.get("en_ligne") === "1",
  };
}

/** Une saisie sans mot positif ne déclenche aucune requête. */
export function demandeDesResultats(adresse: string): Demande | undefined {
  const demande = saisieDesResultats(adresse);
  return demande && aDesMots(demande) ? demande : undefined;
}

/** Critères tels que le serveur doit les rappeler pour cette demande. */
function rappel(demande: Demande): FiltresRappeles {
  const filtres = demande.filtres || {};
  const depuis = minuit(filtres.depuis, 0);
  const avant = minuit(filtres.jusqua, 1);
  return {
    expediteur: filtres.expediteur || null,
    destinataire: filtres.destinataire || null,
    objet: filtres.objet || null,
    texte: filtres.texte || null,
    piece: filtres.piece || null,
    aussi: filtres.aussi || null,
    sans: filtres.sans || null,
    expression: filtres.expression || null,
    pieces: Boolean(filtres.pieces),
    depuis: depuis === undefined ? null : depuis,
    avant: avant === undefined ? null : avant,
  };
}

/** Forme comparable d’un rappel de critères, quel que soit l’ordre de ses clés. */
function empreinte(filtres: FiltresRappeles | undefined) {
  if (!filtres) return "";
  return JSON.stringify([
    ...CHAMPS.map((champ) => filtres[champ]),
    filtres.pieces,
    filtres.depuis,
    filtres.avant,
  ]);
}

export function parametresDe(demande: Demande, curseur?: string) {
  const parametres = new URLSearchParams({
    requete: demande.requete,
    perimetre: demande.perimetre,
  });
  if (demande.sousDossiers) parametres.set("sous_dossiers", "1");
  if (demande.tri) parametres.set("inclure_tri", "1");
  const criteres = rappel(demande);
  for (const champ of CHAMPS) {
    const valeur = criteres[champ];
    if (valeur) parametres.set(champ, valeur);
  }
  if (criteres.pieces) parametres.set("pieces", "1");
  if (criteres.depuis !== null)
    parametres.set("depuis", String(criteres.depuis));
  if (criteres.avant !== null) parametres.set("avant", String(criteres.avant));
  if (demande.enLigne) parametres.set("en_ligne", "1");
  if (demande.taille) parametres.set("taille", String(demande.taille));
  if (curseur) parametres.set("curseur", curseur);
  return parametres;
}

/**
 * Lettre précise d’un résultat dans son fil. Une lettre retenue par le tri se
 * retrouve dans son écran : les nouveaux expéditeurs ou l’historique.
 */
export function cheminDuResultat(resultat: Resultat) {
  if (resultat.tri === "en_attente") return "/nouveaux-expediteurs";
  if (resultat.tri === "refuse") return "/historique-du-tri";
  const fil = encodeURIComponent(resultat.source?.original || resultat.fil);
  return `/fil/${fil}/message/${encodeURIComponent(resultat.message)}`;
}

/** Une page de résultats. Une réponse qui ne correspond pas à la demande est refusée. */
export async function lireRecherche(
  demande: Demande,
  curseur?: string,
  selection = false,
  compte?: number,
): Promise<PageRecherche> {
  const parametres = parametresDe(demande, curseur);
  if (selection) parametres.set("selection", "1");
  const reponse = await requeteDe(compte)(`/search?${parametres}`);
  const page: PageRecherche | null = await reponse.json();
  if (
    page?.requete !== demande.requete ||
    (compte !== undefined && page.compte !== compte) ||
    page.perimetre !== demande.perimetre ||
    page.inclure_tri !== demande.tri ||
    page.sous_dossiers !== Boolean(demande.sousDossiers) ||
    empreinte(page.filtres) !== empreinte(rappel(demande)) ||
    (page.en_ligne === null) === Boolean(demande.enLigne) ||
    !Array.isArray(page.resultats) ||
    typeof page.couverture?.import_en_cours !== "boolean"
  ) {
    throw new Error("Les résultats reçus ne répondent pas à cette recherche.");
  }
  return page;
}

export type EtatRecherche =
  | { statut: "vide" }
  | { statut: "chargement" | "erreur"; demande: Demande }
  | {
      statut: "pret";
      demande: Demande;
      page: PageRecherche;
      /** Chargement de la page suivante. */
      complement?: boolean;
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
    // Le complément IMAP ne doit pas faire disparaître les premiers résultats.
    const local =
      courant.statut === "pret" &&
      courant.demande.reunie === demande.reunie &&
      demande.enLigne &&
      cheminDesResultats(courant.demande) ===
        cheminDesResultats({ ...demande, enLigne: false })
        ? courant
        : undefined;
    if (local) ecrire({ ...local, demande, complement: true });
    else ecrire({ statut: "chargement", demande });
    try {
      const page = await lire(demande);
      if (mienne === derniere)
        ecrire({ statut: "pret", demande, page, suite: "attente" });
    } catch {
      if (mienne !== derniere) return;
      if (local)
        ecrire({
          ...local,
          demande,
          page: { ...local.page, en_ligne: "indisponible" },
        });
      else ecrire({ statut: "erreur", demande });
    }
  }
  async function suite() {
    const avant = courant;
    if (
      avant.statut !== "pret" ||
      avant.complement ||
      avant.suite === "en_cours"
    )
      return;
    const curseur = avant.page.curseur_suivant;
    if (!curseur) return;
    const mienne = derniere;
    ecrire({ ...avant, suite: "en_cours" });
    try {
      const suivant = avant.page.reunion?.lire || lire;
      const page = await suivant(avant.demande, curseur);
      const resultats = [...avant.page.resultats, ...page.resultats];
      if (mienne === derniere)
        ecrire({ ...avant, page: { ...page, resultats }, suite: "attente" });
    } catch {
      if (mienne === derniere) ecrire({ ...avant, suite: "echec" });
    }
  }
  /** Garde les pages déjà chargées quand un geste ne change que leurs lignes. */
  function corriger(
    demande: Demande,
    modifier: (lignes: Resultat[]) => Resultat[],
  ) {
    if (courant.statut !== "pret" || courant.demande !== demande) return;
    const page = courant.page;
    ecrire({
      ...courant,
      page: { ...page, resultats: modifier(page.resultats) },
    });
  }
  function effacer() {
    derniere = Symbol("recherche");
    ecrire({ statut: "vide" });
  }
  return { etat, chercher, suite, effacer, corriger };
}

export type Recherche = ReturnType<typeof creerRecherche>;
