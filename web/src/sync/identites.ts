import { request } from "./api";
import type { Contenu } from "./brouillons-api";
import { ressource } from "./ressource";

/** Signature d’une identité. Le serveur assainit son HTML. */
export interface Signature {
  texte: string;
  html: string;
}

/** Identité d’envoi d’une boîte. */
export interface Identite {
  id: number;
  nom: string;
  adresse: string;
  signature: Signature;
  par_defaut: boolean;
}

/** Format dans lequel un nouveau message s’écrit. */
export type Format = "html" | "texte";

export interface PreferencesRedaction {
  format: Format;
  /** Ctrl ou Cmd + Entrée envoie le message. */
  raccourci_envoi: boolean;
  /**
   * Secondes pendant lesquelles un envoi immédiat peut encore être annulé. Zéro ou
   * absent : aucun délai.
   */
  delai_annulation?: number;
}

/** Délais d’annulation proposés, en secondes. Zéro : aucun délai. */
export const DELAIS_ANNULATION = [0, 5, 10, 20, 30] as const;

export const identites = {
  async lister(): Promise<Identite[]> {
    return (await (await request("/identities")).json()).identites;
  },
  async modifier(
    id: number,
    nom: string,
    signature: Signature,
  ): Promise<Identite> {
    return (
      await request(`/identities/${id}`, "PUT", { nom, signature })
    ).json();
  },
  async preferences(): Promise<PreferencesRedaction> {
    return (await request("/compose-preferences")).json();
  },
  async regler(
    preferences: PreferencesRedaction,
  ): Promise<PreferencesRedaction> {
    return (await request("/compose-preferences", "PUT", preferences)).json();
  },
};
export type AccesIdentites = typeof identites;

function echapper(texte: string) {
  return texte
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/** Bloc ajouté au texte d’un nouveau message, sous la ligne de saisie. */
export function blocTexte(signature: Signature) {
  return signature.texte ? `\n\n-- \n${signature.texte}` : "";
}

/**
 * Bloc ajouté au HTML d’un nouveau message, sous le paragraphe de saisie. Une
 * signature sans HTML reprend son texte, ligne à ligne.
 */
export function blocHtml(signature: Signature) {
  const html =
    signature.html || echapper(signature.texte).replaceAll("\n", "<br>");
  return html ? `<div>-- <br>${html}</div>` : "";
}

/** Libellé d’une identité dans la ligne De : son nom puis son adresse. */
export function libelleIdentite(identite: { nom: string; adresse: string }) {
  return identite.nom
    ? `${identite.nom} <${identite.adresse}>`
    : identite.adresse;
}

export interface Reglages {
  /** Identités de la boîte, celle par défaut d’abord. */
  identites: Identite[];
  preferences: PreferencesRedaction;
}

/** Contenu de départ d’un nouveau message : identité par défaut, sa signature et le format. */
export function modeleNouveau(reglages: Reglages): Contenu | undefined {
  const identite =
    reglages.identites.find((i) => i.par_defaut) ?? reglages.identites[0];
  if (!identite) return undefined;
  const { format } = reglages.preferences;
  const html = blocHtml(identite.signature);
  return {
    destinataires: { to: [], cc: [], bcc: [] },
    objet: "",
    texte: blocTexte(identite.signature),
    html: format === "html" && html ? `<p><br></p>${html}` : "",
    identite: identite.adresse,
    format,
  };
}

/** Identités et préférences de rédaction de la boîte, partagées par ses écrans. */
export function creerReglagesRedaction(acces: AccesIdentites = identites) {
  const source = ressource<Reglages>(async () => {
    const [liste, preferences] = await Promise.all([
      acces.lister(),
      acces.preferences(),
    ]);
    return { identites: liste, preferences };
  });
  const lus = () => {
    const etat = source.etat();
    return etat.statut === "pret" ? etat.valeur : undefined;
  };
  return {
    etat: source.etat,
    charger: source.charger,
    /** Lit les réglages s’ils ne l’ont pas encore été. */
    assurer: () => (source.valeur() ? Promise.resolve() : source.charger()),
    identites: () => lus()?.identites ?? [],
    preferences: () => lus()?.preferences,
    /** Le modèle d’un nouveau message, une fois les réglages lus. */
    async modele(): Promise<Contenu | undefined> {
      if (!source.valeur()) await source.charger();
      const reglages = source.valeur();
      return reglages && modeleNouveau(reglages);
    },
    /** Remplace les réglages par ceux que le serveur vient d’enregistrer. */
    remplacer(reglages: Reglages) {
      source.corriger(() => reglages, reglages);
    },
    acces,
  };
}
export type ReglagesRedaction = ReturnType<typeof creerReglagesRedaction>;
