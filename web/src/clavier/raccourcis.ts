import type { CleLibelle } from "../i18n";
import { PILES } from "../sync/piles";

/** Partie de l’application où vaut un raccourci, telle que l’aide la présente. */
export type Lieu = "partout" | "liste" | "fil";

interface Definition {
  /** Valeurs de `KeyboardEvent.key`, en minuscules. */
  readonly touches: readonly string[];
  readonly libelle: CleLibelle;
  readonly lieu: Lieu;
  /** Maintenue, la touche répète son geste, comme pour parcourir les lignes. */
  readonly repetable?: boolean;
  /** Le geste vaut aussi quand une boîte de dialogue est ouverte. */
  readonly surDialogue?: boolean;
}

const [plusTard, deCote] = PILES;

/**
 * Raccourcis tapés hors des champs de saisie. Chacun est déclaré ici, qu’un écran
 * lui donne une action ou non : sans action, sa touche reste sans effet.
 */
export const RACCOURCIS = {
  menu: {
    touches: ["h"],
    libelle: "shortcutMenu",
    lieu: "partout",
    surDialogue: true,
  },
  recherche: {
    touches: ["s", "/"],
    libelle: "shortcutSearch",
    lieu: "partout",
  },
  ecrire: { touches: ["w", "c"], libelle: "shortcutCompose", lieu: "partout" },
  aide: { touches: ["?"], libelle: "shortcutHelp", lieu: "partout" },
  suivant: {
    touches: ["j", "arrowdown"],
    libelle: "shortcutNext",
    lieu: "liste",
    repetable: true,
  },
  precedent: {
    touches: ["k", "arrowup"],
    libelle: "shortcutPrevious",
    lieu: "liste",
    repetable: true,
  },
  selectionner: { touches: ["x"], libelle: "shortcutSelect", lieu: "liste" },
  etendreSuivant: {
    touches: ["shift+j", "shift+arrowdown"],
    libelle: "shortcutExtendNext",
    lieu: "liste",
    repetable: true,
  },
  etendrePrecedent: {
    touches: ["shift+k", "shift+arrowup"],
    libelle: "shortcutExtendPrevious",
    lieu: "liste",
    repetable: true,
  },
  toutSelectionner: {
    touches: ["mod+a"],
    libelle: "shortcutSelectAll",
    lieu: "liste",
  },
  deselectionner: {
    touches: ["escape"],
    libelle: "shortcutDeselect",
    lieu: "liste",
  },
  // Actions de la barre de sélection : elles ne valent que pendant une sélection.
  plusTardSelection: {
    touches: [plusTard.touche],
    libelle: "shortcutReplyLaterSelection",
    lieu: "liste",
  },
  deCoteSelection: {
    touches: [deCote.touche],
    libelle: "shortcutSetAsideSelection",
    lieu: "liste",
  },
  luSelection: {
    touches: ["shift+i"],
    libelle: "shortcutReadSelection",
    lieu: "liste",
  },
  nonLuSelection: {
    touches: ["shift+u"],
    libelle: "shortcutUnreadSelection",
    lieu: "liste",
  },
  archiverSelection: {
    touches: ["e"],
    libelle: "shortcutArchiveSelection",
    lieu: "liste",
  },
  supprimerSelection: {
    touches: ["delete", "#"],
    libelle: "shortcutTrashSelection",
    lieu: "liste",
  },
  // Dans le Flux, comme dans The Feed : la carte qui a le focus.
  transfererFlux: {
    touches: ["f"],
    libelle: "shortcutForwardFeed",
    lieu: "liste",
  },
  repondre: { touches: ["r"], libelle: "shortcutReply", lieu: "fil" },
  // Les piles nomment leur raccourci : chacune le lie sous sa marque.
  [plusTard.marque]: {
    touches: [plusTard.touche],
    libelle: plusTard.action,
    lieu: "fil",
  },
  [deCote.marque]: {
    touches: [deCote.touche],
    libelle: deCote.action,
    lieu: "fil",
  },
  archiverFil: {
    touches: ["e"],
    libelle: "shortcutArchiveThread",
    lieu: "fil",
  },
  actions: { touches: ["m"], libelle: "shortcutMore", lieu: "fil" },
  retour: { touches: ["escape"], libelle: "shortcutBack", lieu: "fil" },
} as const satisfies Record<string, Definition>;

export type NomRaccourci = keyof typeof RACCOURCIS;
const NOMS = Object.keys(RACCOURCIS) as NomRaccourci[];

// Ces entrées se cochent ou se cliquent : une lettre n’y écrit rien.
const COMMANDES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

/** Vrai quand la touche écrit dans un champ : le texte passe alors avant le raccourci. */
export function estSaisie(cible: EventTarget | null) {
  if (!(cible instanceof Element)) return false;
  if (cible instanceof HTMLInputElement) return !COMMANDES.has(cible.type);
  return (
    cible.closest(
      "textarea,select,[contenteditable]:not([contenteditable=false])",
    ) !== null
  );
}

/**
 * Noms d’une pression, du plus précis au plus large : `mod+` devant Ctrl ou Cmd, seul ;
 * avec Maj, `shift+` devant la touche, puis la touche seule, pour qu’une majuscule ou
 * un « ? » garde son raccourci.
 */
export function nomsDePression(e: KeyboardEvent): string[] {
  const touche = e.key.toLowerCase();
  if (e.ctrlKey || e.metaKey) return [`mod+${touche}`];
  return e.shiftKey ? [`shift+${touche}`, touche] : [touche];
}

/**
 * Écoute le clavier d’une fenêtre. Chaque raccourci va à la dernière action liée,
 * celle de l’écran monté en dernier ; la précédente reprend quand elle se retire.
 */
export function creerClavier(fenetre: Window) {
  const actions = new Map<NomRaccourci, (() => void)[]>();
  function recevoir(e: KeyboardEvent) {
    if (e.defaultPrevented || e.isComposing) return;
    if (e.altKey || estSaisie(e.target)) return;
    const nom = nomsDePression(e)
      .map((touche) =>
        NOMS.find(
          (n) =>
            (RACCOURCIS[n].touches as readonly string[]).includes(touche) &&
            actions.get(n)?.length,
        ),
      )
      .find(Boolean);
    if (!nom) return;
    const definition: Definition = RACCOURCIS[nom];
    if (e.repeat && !definition.repetable) return;
    const dialogue = fenetre.document.querySelector("dialog[open]");
    if (dialogue && !definition.surDialogue) return;
    e.preventDefault();
    actions.get(nom)?.at(-1)?.();
  }
  fenetre.addEventListener("keydown", recevoir);
  return {
    /** Donne une action au raccourci. Rend de quoi la retirer. */
    lier(nom: NomRaccourci, action: () => void) {
      const pile = actions.get(nom) ?? [];
      pile.push(action);
      actions.set(nom, pile);
      return () => {
        const rang = pile.lastIndexOf(action);
        if (rang >= 0) pile.splice(rang, 1);
      };
    },
    arreter() {
      fenetre.removeEventListener("keydown", recevoir);
    },
  };
}

export type Clavier = ReturnType<typeof creerClavier>;

/** Le clavier de la page, partagé par les écrans. */
export const clavier = creerClavier(window);
