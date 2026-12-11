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
}) {
  let zone!: HTMLDivElement;
  const publier = () => props.changer(zone.innerHTML, zone.innerText);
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
    // Une copie locale n’a pas encore traversé l’assainissement du serveur.
    zone.innerHTML = DOMPurify.sanitize(props.initial, {
      ALLOWED_TAGS:
        "p div br hr span strong b em i u s blockquote pre code ol ul li a h1 h2 h3 h4 h5 h6 sub sup small table thead tbody tfoot tr th td caption dl dt dd figure figcaption".split(
          " ",
        ),
      ALLOWED_ATTR: [
        "href",
        "rel",
        "lang",
        "dir",
        "title",
        "colspan",
        "rowspan",
      ],
      ALLOW_DATA_ATTR: false,
      ALLOW_ARIA_ATTR: false,
    });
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
