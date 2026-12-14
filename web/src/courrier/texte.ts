/** Ramène un libellé à sa forme de recherche : sans accents, en minuscules. */
export function normaliser(texte: string) {
  return texte
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLocaleLowerCase("fr")
    .trim();
}

/** Le texte d’un modèle sans HTML, une ligne par ligne. */
export function texteEnHtml(texte: string) {
  const echappe = texte
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  return echappe.split("\n").join("<br>");
}
