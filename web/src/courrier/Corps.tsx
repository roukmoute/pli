import { Loading, lazy, onSettled, Show } from "solid-js";
import { t } from "../i18n";
import type { Redaction } from "../sync/redaction";
import type { Curseur } from "./curseur";
import styles from "./redaction.module.css";

// L’éditeur ne se charge qu’à la première rédaction en HTML.
const Editeur = lazy(() => import("./Editeur"));

/** Corps d’une rédaction en texte : le message part sans partie HTML. */
function CorpsTexte(props: {
  redaction: Redaction;
  focus?: boolean;
  curseur?: Curseur;
}) {
  let zone!: HTMLTextAreaElement;
  // La zone reprend le brouillon une fois, puis suit la saisie.
  onSettled(() => {
    zone.value = props.redaction.contenu().texte;
    // Un champ qui a déjà le focus le garde.
    if (document.activeElement !== document.body) return;
    if (props.curseur) {
      zone.focus();
      zone.setSelectionRange(props.curseur.debut, props.curseur.fin);
    } else if (props.focus) {
      zone.focus();
      zone.setSelectionRange(0, 0);
    }
  });
  return (
    <textarea
      ref={zone}
      class={styles.corpsTexte}
      aria-label={t("body")}
      onInput={(e) =>
        props.redaction.modifier({ texte: e.currentTarget.value, html: "" })
      }
    />
  );
}

/** Corps d’une rédaction : mis en forme en HTML, brut en texte. */
export function CorpsRedaction(props: {
  redaction: Redaction;
  /** Place le curseur au début du corps à l’ouverture, devant le texte cité. */
  focus?: boolean;
  /** Passage à sélectionner à l’ouverture, relevé dans un autre éditeur du même brouillon. */
  curseur?: Curseur;
}) {
  const redaction = props.redaction;
  return (
    <Show
      when={redaction.contenu().format === "texte"}
      fallback={
        <Loading fallback={<p role="status">{t("editorLoading")}</p>}>
          <Editeur
            focus={props.focus}
            initial={redaction.contenu().html}
            changer={(html, texte) => redaction.modifier({ html, texte })}
            curseur={props.curseur}
          />
        </Loading>
      }
    >
      <CorpsTexte
        redaction={redaction}
        focus={props.focus}
        curseur={props.curseur}
      />
    </Show>
  );
}
