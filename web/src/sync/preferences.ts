import { createSignal } from "solid-js";
import {
  choisirLangue,
  type Langue,
  memoriserLangue,
  oublierLangue,
} from "../i18n";
import { choisirAffichage } from "../i18n/dates";
import { request } from "./api";
import { ressource } from "./ressource";

export type Theme = "clair" | "sombre" | "systeme";
export type FormatHoraire = "24h" | "12h";
export type Largeur = "normale" | "large";
export type Densite = "confortable" | "compacte";

/** Une préférence telle que le compte la voit. */
export interface Etat<T> {
  valeur: T;
  /** La valeur vient de l’instance ou du comportement par défaut, pas du compte. */
  herite: boolean;
  /** Faux quand l’administration a fixé ce réglage pour toute l’instance. */
  modifiable: boolean;
}

/** Préférences du compte, et réglages de l’instance que chaque appareil peut changer. */
export interface Preferences {
  langue: Etat<Langue>;
  /** Sans valeur : le fuseau de l’appareil. */
  fuseau: Etat<string | null>;
  format_horaire: Etat<FormatHoraire>;
  lignes_par_page: Etat<number>;
  lu_a_l_ouverture: Etat<boolean>;
  lecture_en_serie: Etat<boolean>;
  theme: Etat<Theme>;
  largeur_lecture: Etat<Largeur>;
  densite: Etat<Densite>;
}

/** Préférences propres au compte. Sans valeur, chacune suit l’instance. */
export interface ChoixDuCompte {
  langue?: Langue | null;
  fuseau?: string | null;
  format_horaire?: FormatHoraire | null;
  lignes_par_page?: number | null;
  lu_a_l_ouverture?: boolean | null;
  lecture_en_serie?: boolean | null;
}

const REGLAGES: readonly (keyof Preferences)[] = [
  "langue",
  "fuseau",
  "format_horaire",
  "lignes_par_page",
  "lu_a_l_ouverture",
  "lecture_en_serie",
  "theme",
  "largeur_lecture",
  "densite",
];

/** Vrai pour une réponse qui porte chaque réglage avec sa valeur. */
export function sontPreferences(corps: unknown): corps is Preferences {
  if (typeof corps !== "object" || corps === null) return false;
  const reglages = corps as Record<string, unknown>;
  return REGLAGES.every((cle) => {
    const etat = reglages[cle];
    return typeof etat === "object" && etat !== null && "valeur" in etat;
  });
}

// Une réponse incomplète, d’un serveur plus ancien par exemple, laisse les valeurs par
// défaut au lieu d’arrêter le courrier.
async function lues(reponse: Response): Promise<Preferences> {
  const corps: unknown = await reponse.json();
  if (!sontPreferences(corps)) throw new Error("Préférences illisibles.");
  return corps;
}

export const preferences = {
  async lire(): Promise<Preferences> {
    return lues(await request("/preferences"));
  },
  async regler(choix: ChoixDuCompte): Promise<Preferences> {
    return lues(await request("/preferences", "PUT", choix));
  },
};
export type AccesPreferences = typeof preferences;

/** Préférences du compte, lues une fois par session et remplacées à chaque enregistrement. */
export function creerPreferences(acces: AccesPreferences = preferences) {
  const source = ressource<Preferences>(() => acces.lire());
  return {
    etat: source.etat,
    charger: source.charger,
    valeur: source.valeur,
    remplacer(nouvelles: Preferences) {
      source.corriger(() => nouvelles, nouvelles);
    },
    acces,
  };
}
export type SourcePreferences = ReturnType<typeof creerPreferences>;

/** Ce que le courrier fait de lui-même, d’après les préférences du compte. */
export interface Comportement {
  /** Ouvrir une lettre non lue la marque comme lue. */
  luALOuverture: boolean;
}

const [comportement, poserComportement] = createSignal<Comportement>({
  luALOuverture: true,
});

export { comportement };

export function choisirComportement(nouveau: Comportement) {
  poserComportement(nouveau);
}

const propre = <T>(etat: Etat<T>) => (etat.herite ? null : etat.valeur);

/** Choix propres au compte, d’après sa vue : les valeurs héritées restent vides. */
export function choixDe(p: Preferences): ChoixDuCompte {
  return {
    langue: propre(p.langue),
    fuseau: propre(p.fuseau),
    format_horaire: propre(p.format_horaire),
    lignes_par_page: propre(p.lignes_par_page),
    lu_a_l_ouverture: propre(p.lu_a_l_ouverture),
    lecture_en_serie: propre(p.lecture_en_serie),
  };
}

/** Réglages propres à cet appareil, gardés d’une session à l’autre. */
export interface ChoixAppareil {
  theme?: Theme;
  largeur_lecture?: Largeur;
  densite?: Densite;
}

// Gardés au-delà de la déconnexion sur un appareil de confiance : ils décrivent
// l’appareil, pas le compte. Un appareil partagé les oublie (`oublierAppareil`).
const APPAREIL = "pli.preferences.appareil";

export function lireAppareil(stockage: Storage = localStorage): ChoixAppareil {
  try {
    const lu: unknown = JSON.parse(stockage.getItem(APPAREIL) ?? "{}");
    return lu && typeof lu === "object" ? (lu as ChoixAppareil) : {};
  } catch {
    return {};
  }
}

export function ecrireAppareil(
  choix: ChoixAppareil,
  stockage: Storage = localStorage,
) {
  stockage.setItem(APPAREIL, JSON.stringify(choix));
}

/**
 * Un appareil partagé ne garde rien après la déconnexion : ni son apparence, ni la langue
 * que la boîte lui a donnée.
 */
export function oublierAppareil(stockage: Storage = localStorage) {
  stockage.removeItem(APPAREIL);
  oublierLangue(stockage);
}

/** Valeur appliquée : celle de l’appareil si l’instance la laisse libre. */
export function retenue<T>(instance: Etat<T>, appareil: T | undefined): T {
  return instance.modifiable && appareil !== undefined
    ? appareil
    : instance.valeur;
}

/** Apparence que l’appareil applique : thème, largeur de lecture et densité. */
export interface Apparence {
  theme: Theme;
  largeur_lecture: Largeur;
  densite: Densite;
}

/** Pose l’apparence sur la page : les jetons de style en dépendent. */
export function poserApparence(racine: HTMLElement, a: Apparence) {
  racine.dataset.theme = a.theme;
  racine.dataset.lecture = a.largeur_lecture;
  racine.dataset.densite = a.densite;
}

export function apparenceDe(
  p: Pick<Preferences, "theme" | "largeur_lecture" | "densite">,
  appareil: ChoixAppareil,
): Apparence {
  return {
    theme: retenue(p.theme, appareil.theme),
    largeur_lecture: retenue(p.largeur_lecture, appareil.largeur_lecture),
    densite: retenue(p.densite, appareil.densite),
  };
}

/** Applique les préférences : langue, dates, comportement et apparence de l’appareil. */
export function appliquerPreferences(
  p: Preferences,
  stockage: Storage = localStorage,
  racine: HTMLElement = document.documentElement,
) {
  choisirLangue(p.langue.valeur);
  memoriserLangue(p.langue.valeur, stockage);
  choisirAffichage({
    fuseau: p.fuseau.valeur ?? undefined,
    format: p.format_horaire.valeur,
  });
  choisirComportement({ luALOuverture: p.lu_a_l_ouverture.valeur });
  poserApparence(racine, apparenceDe(p, lireAppareil(stockage)));
}

/** Rend à la page son apparence par défaut, hors du courrier. */
export function effacerApparence(
  racine: HTMLElement = document.documentElement,
) {
  delete racine.dataset.theme;
  delete racine.dataset.lecture;
  delete racine.dataset.densite;
}
