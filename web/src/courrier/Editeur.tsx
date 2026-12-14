import DOMPurify from "dompurify";
import { For, onSettled } from "solid-js";
import { t } from "../i18n";
import { type Curseur, placerCurseur } from "./curseur";
import styles from "./redaction.module.css";

// Libellé, commande d’édition du navigateur et valeur éventuelle.
const COMMANDES = [
  ["bold", "bold", undefined],
  ["italic", "italic", undefined],
  ["bulletList", "insertUnorderedList", undefined],
  ["numberedList", "insertOrderedList", undefined],
  ["quote", "formatBlock", "blockquote"],
  ["endQuote", "outdent", undefined],
] as const;
const ADRESSE = /^(?:https?:|mailto:)/iu;

/** Ce qu’un modèle apporte au corps : son texte et son HTML assaini. */
export interface Insertion {
  texte: string;
  html: string;
}
/** Insère au curseur, ou remplace tout le corps. */
export type Inserer = (contenu: Insertion, remplacer: boolean) => void;

// Une copie locale n’a pas encore traversé l’assainissement du serveur.
function nettoyer(html: string) {
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS:
      "p div br hr span strong b em i u s blockquote pre code ol ul li a h1 h2 h3 h4 h5 h6 sub sup small table thead tbody tfoot tr th td caption dl dt dd figure figcaption".split(
        " ",
      ),
    ALLOWED_ATTR: ["href", "rel", "lang", "dir", "title", "colspan", "rowspan"],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
  });
}

/** Le texte d’un modèle sans HTML, une ligne par ligne. */
export function texteEnHtml(texte: string) {
  const echappe = texte
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  return echappe.split("\n").join("<br>");
}

/**
 * Corps du message, mis en forme par les commandes d’édition du navigateur.
 * Le serveur assainit le HTML à chaque enregistrement.
 */
export default function Editeur(props: {
  /** HTML déjà assaini du brouillon repris. */
  initial: string;
  changer: (html: string, texte: string) => void;
  /** Place le curseur au début du corps à l’ouverture, devant le texte cité. */
  focus?: boolean;
  /** Passage à sélectionner à l’ouverture, relevé dans un autre éditeur du même brouillon. */
  curseur?: Curseur;
  /** Nom de la zone de saisie, le corps du message par défaut. */
  libelle?: string;
  /** Reçoit de quoi insérer un modèle dans ce corps. */
  inserer?: (inserer: Inserer) => void;
}) {
  let zone!: HTMLDivElement;
  const publier = () => props.changer(zone.innerHTML, zone.innerText);
  // Dernière sélection dans le corps : un modèle s’y insère, même après un clic ailleurs.
  let selection: Range | undefined;
  function garder() {
    const courante = document.getSelection();
    if (courante?.rangeCount && zone.contains(courante.anchorNode))
      selection = courante.getRangeAt(0).cloneRange();
  }
  function inserer(contenu: Insertion, remplacer: boolean) {
    const html = nettoyer(contenu.html || texteEnHtml(contenu.texte));
    // Une sélection d’un contenu remplacé ne désigne plus rien dans le corps.
    const gardee =
      selection && zone.contains(selection.startContainer)
        ? selection
        : undefined;
    if (remplacer) {
      zone.innerHTML = html;
      selection = undefined;
    } else {
      const ici = gardee ?? document.createRange();
      if (!gardee) {
        ici.selectNodeContents(zone);
        ici.collapse(false);
      }
      ici.deleteContents();
      const fragment = ici.createContextualFragment(html);
      const fin = fragment.lastChild;
      ici.insertNode(fragment);
      // Le curseur reprend juste après le texte inséré.
      if (fin) {
        ici.setStartAfter(fin);
        ici.collapse(true);
        selection = ici;
      }
    }
    publier();
  }
  function appliquer(commande: string, valeur?: string) {
    zone.focus();
    document.execCommand(commande, false, valeur);
    publier();
  }
  function lier() {
    const adresse = (window.prompt(t("linkAddress")) || "").trim();
    if (adresse)
      appliquer(
        "createLink",
        ADRESSE.test(adresse) ? adresse : `https://${adresse}`,
      );
  }
  onSettled(() => {
    document.addEventListener("selectionchange", garder);
    return () => document.removeEventListener("selectionchange", garder);
  });
  onSettled(() => {
    zone.innerHTML = nettoyer(props.initial);
    props.inserer?.(inserer);
    // Un champ choisi pendant le chargement de l’éditeur garde le focus.
    if (document.activeElement !== document.body) return;
    if (props.curseur) placerCurseur(zone, props.curseur);
    else if (props.focus) zone.focus();
  });
  return (
    <div class={styles.editeur}>
      {/* Le clic sur une commande ne retire pas la sélection du texte. */}
      <div
        role="toolbar"
        aria-label={t("formatting")}
        class={styles.outils}
        onMouseDown={(e) => e.preventDefault()}
      >
        <For each={COMMANDES}>
          {([cle, commande, valeur]) => (
            <button
              type="button"
              class={styles.outil}
              onClick={() => appliquer(commande, valeur)}
            >
              {t(cle)}
            </button>
          )}
        </For>
        <button type="button" class={styles.outil} onClick={lier}>
          {t("link")}
        </button>
      </div>
      {/* biome-ignore lint/a11y/useSemanticElements: un textarea ne porte pas de mise en forme */}
      {/* biome-ignore lint/a11y/useFocusableInteractive: une zone modifiable reçoit le focus d’elle-même */}
      <div
        ref={zone}
        class={styles.corps}
        contenteditable="true"
        role="textbox"
        aria-multiline="true"
        aria-label={props.libelle ?? t("body")}
        onInput={publier}
      />
    </div>
  );
}
