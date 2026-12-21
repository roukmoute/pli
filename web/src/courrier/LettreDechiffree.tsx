/**
 * Contenu d’une lettre déchiffrée dans ce navigateur. Il passe par la même politique
 * d’assainissement que les lettres rendues par le serveur, puis s’affiche dans le même
 * cadre isolé. Il ne va ni dans le cache de l’appareil ni dans l’index de recherche.
 * Ce module, et DOMPurify avec lui, ne se charge qu’à la demande.
 */
import DOMPurify from "dompurify";
import { For, onSettled, Show } from "solid-js";
import { t } from "../i18n";
import type { Contenu } from "../pgp/mime";
import { documentMessage } from "./document-message";
import styles from "./lecture.module.css";

/** Balises, attributs et adresses que garde la politique du serveur (ammonia). */
const POLITIQUE = {
  ALLOWED_TAGS: [
    ...["p", "div", "span", "br", "hr", "a", "strong", "b", "em", "i", "u"],
    ...["s", "small", "sub", "sup", "blockquote", "pre", "code"],
    ...["h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "dl", "dt", "dd"],
    ...["table", "thead", "tbody", "tfoot", "tr", "th", "td", "caption"],
    ...["figure", "figcaption"],
  ],
  ALLOWED_ATTR: ["lang", "dir", "title", "href", "colspan", "rowspan"],
  ALLOWED_URI_REGEXP: /^(?:https?|mailto):/i,
  FORBID_CONTENTS: [
    ...["form", "iframe", "object", "template", "svg", "math"],
    ...["script", "style"],
  ],
};

const echapper = (texte: string) =>
  texte.replace(
    /[&<>]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c] ?? c,
  );

/** HTML assaini du contenu : son HTML s’il en a un, sinon son texte tel qu’il s’écrit. */
export function htmlDe(contenu: Contenu) {
  if (contenu.html) return DOMPurify.sanitize(contenu.html, POLITIQUE);
  return `<pre>${echapper(contenu.texte)}</pre>`;
}

export default function LettreDechiffree(props: { contenu: Contenu }) {
  const document = documentMessage(
    { html: htmlDe(props.contenu), images: [], pieces: [] },
    false,
    new Map(),
  );
  // Les pièces se téléchargent depuis la mémoire de l’onglet, le temps de la lecture.
  const pieces = props.contenu.pieces.map((piece) => ({
    nom: piece.nom,
    url: URL.createObjectURL(
      new Blob([piece.octets.slice()], { type: "application/octet-stream" }),
    ),
  }));
  onSettled(() => () => {
    for (const piece of pieces) URL.revokeObjectURL(piece.url);
  });
  return (
    <>
      <iframe
        class={styles.corps}
        title={t("body")}
        sandbox={document.sandbox}
        referrerpolicy="no-referrer"
        srcdoc={document.srcdoc}
      />
      <Show when={pieces.length}>
        <ul aria-label={t("pgpDecryptedParts")}>
          <For each={pieces}>
            {(piece) => (
              <li>
                <a href={piece.url} download={piece.nom}>
                  {piece.nom}
                </a>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </>
  );
}
