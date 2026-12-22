import type { IntentionTri } from "./tri-api";
import type { Fil, PageFils, Vue } from "./vues";

function cible(vue: Vue, action: IntentionTri, inbox: boolean) {
  return action.choix === "accepte" && (inbox || vue === action.destination);
}

function fusionner(ancien: Fil, ajoute: Fil): Fil {
  const dernier = ajoute.date >= ancien.date ? ajoute : ancien;
  return {
    ...dernier,
    nombre_messages: ancien.nombre_messages + ajoute.nombre_messages,
    non_lu: ancien.non_lu || ajoute.non_lu,
    etoile: ancien.etoile || ajoute.etoile,
    repondu: ancien.repondu || ajoute.repondu,
    transfere: ancien.transfere || ajoute.transfere,
    piece_jointe: ancien.piece_jointe || ajoute.piece_jointe,
  };
}

// Même ordre que l’index de page, y compris pour les copies antérieures du cache.
export function rangFil(fil: Pick<Fil, "date" | "ouverture" | "non_lu">) {
  const arrivee = fil.date * 1_000_000;
  return fil.non_lu ? arrivee : (fil.ouverture ?? arrivee);
}

export function comparerFils(a: Fil, b: Fil) {
  const ecart = rangFil(b) - rangFil(a);
  if (ecart) return ecart;
  if (a.id === b.id) return 0;
  return a.id < b.id ? 1 : -1;
}

export function projeterTri(
  page: PageFils,
  vue: Vue,
  action: IntentionTri,
  inbox: boolean,
): PageFils {
  const { entree } = action;
  const attente =
    entree.etat === "en_attente"
      ? Math.max(0, page.expediteurs_en_attente - 1)
      : page.expediteurs_en_attente;
  if (vue.startsWith("dossier/") && !inbox)
    return { ...page, expediteurs_en_attente: attente };
  const admis = cible(vue, action, inbox);
  const presents = [...page.nouveaux, ...page.deja_vus];
  const fils = new Map(
    presents
      .filter((f) => f.expediteur.adresse !== entree.adresse)
      .map((f) => [f.id, f]),
  );
  if (admis) {
    for (const fil of entree.apercus) {
      const actuel = fils.get(fil.id);
      fils.set(fil.id, actuel ? fusionner(actuel, fil) : fil);
    }
  }
  const tous = Array.from(fils.values()).sort(comparerFils);
  // Les fils situés après la dernière ligne chargée arriveront avec leur page.
  const borne = page.curseur_suivant
    ? presents.sort(comparerFils).at(-1)
    : undefined;
  const charges = borne
    ? tous.filter((f) => comparerFils(f, borne) <= 0)
    : tous;
  return {
    ...page,
    expediteurs_en_attente: attente,
    nouveaux: charges.filter((f) => f.non_lu),
    deja_vus: charges.filter((f) => !f.non_lu),
  };
}

export function amorcerVue(
  compte: number,
  vue: Vue,
  intentions: IntentionTri[],
  inbox: boolean,
  attente: number,
): PageFils | undefined {
  if (!intentions.some((intention) => cible(vue, intention, inbox))) return;
  const portee = vue.startsWith("dossier/")
    ? { dossier: Number(vue.slice("dossier/".length)) }
    : { vue };
  return {
    compte,
    ...portee,
    nouveaux: [],
    deja_vus: [],
    revision: 0,
    expediteurs_en_attente: attente,
    curseur_suivant: null,
    couverture: { import_en_cours: false, proportion_indexee: null },
    compteurs: { reception: 0, flux: 0, justificatifs: 0 },
  };
}
