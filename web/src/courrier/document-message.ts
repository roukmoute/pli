import type { Contenu } from "../sync/lecture";
import { examiner, indice } from "./traceurs";

/**
 * Proportions voulues par l’expéditeur : réduite à la largeur du cadre, une image garde
 * le rapport de ses attributs `width` et `height`, même une entretoise d’un pixel. Le
 * style de la lettre, écrit après, l’emporte.
 */
function proportionner(image: HTMLImageElement) {
  const [largeur, hauteur] = ["width", "height"].map((nom) =>
    Number(image.getAttribute(nom)),
  );
  if (!(largeur > 0 && hauteur > 0)) return;
  image.setAttribute(
    "style",
    `aspect-ratio:${largeur}/${hauteur};${image.getAttribute("style") ?? ""}`,
  );
}

// Les styles restent sans accès réseau même après le clic. Le relais ne reçoit
// que des références aux balises img, jamais une URL extraite d’une feuille.
const DISTANTE = /url\(\s*(?!["']?\s*data:)[^)]*\)/gi;
const IMPORT = /@import[^;]*;?/gi;
const neutraliser = (css: string) => css.replace(DISTANTE, "none");

function sansAppelDistant(racine: DocumentFragment) {
  for (const feuille of racine.querySelectorAll("style")) {
    const css = feuille.innerHTML.replace(IMPORT, "");
    feuille.textContent = neutraliser(css);
  }
  for (const element of racine.querySelectorAll("[style]")) {
    const style = element.getAttribute("style");
    if (style) element.setAttribute("style", neutraliser(style));
  }
}

// Les deux filtres HTML ont déjà retiré les cibles de l’expéditeur. Seul un
// lien web justifie l’ouverture d’un onglet, indépendant du cadre de lecture.
function preparerLiens(racine: DocumentFragment) {
  let sandbox = "";
  for (const lien of racine.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    if (lien.protocol !== "https:" && lien.protocol !== "http:") continue;
    lien.target = "_blank";
    lien.rel = "noopener noreferrer";
    sandbox = "allow-popups allow-popups-to-escape-sandbox";
  }
  return sandbox;
}

export function documentMessage(
  contenu: Contenu,
  distantes: false | ReadonlyMap<number, string>,
  images: ReadonlyMap<number, string>,
  entete?: { objet: string; participants: string; date: string },
) {
  // Un template reste inerte pendant la résolution des références du message.
  const modele = document.createElement("template");
  modele.innerHTML = contenu.html;
  const sandbox = preparerLiens(modele.content);
  for (const image of modele.content.querySelectorAll<HTMLImageElement>("img"))
    proportionner(image);
  sansAppelDistant(modele.content);
  for (const image of modele.content.querySelectorAll<HTMLImageElement>(
    "img[src]",
  )) {
    const numero = indice(image);
    image.removeAttribute("src");
    const ref = contenu.images[numero];
    if (!ref) continue;
    if (
      ref.type === "distante" &&
      !examiner(contenu).autorisables.has(numero)
    ) {
      image.remove();
      continue;
    }
    const donnees =
      ref.type === "integree"
        ? images.get(ref.partie)
        : distantes === false
          ? undefined
          : distantes.get(numero);
    if (donnees) image.setAttribute("src", donnees);
  }
  if (entete) {
    const header = document.createElement("header");
    for (const [balise, texte] of [
      ["h1", entete.objet],
      ["p", entete.participants],
      ["p", entete.date],
    ]) {
      const ligne = document.createElement(balise);
      ligne.textContent = texte;
      header.append(ligne);
    }
    modele.content.prepend(header);
  }
  const srcdoc = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><meta name="referrer" content="no-referrer"><style>html{color-scheme:light}body{margin:0;color:#242237;background:white;font:clamp(1.0625rem,1rem + 0.35vw,1.1875rem)/1.55 system-ui,sans-serif;overflow-wrap:anywhere}img{max-width:100%!important;height:auto}blockquote{border-inline-start:3px solid #dddbe6;margin-inline:0;padding-inline-start:1em;color:#565267}pre{white-space:pre-wrap}body>pre:only-child{font:inherit;margin:0}table{max-width:100%}a{color:#46368c}@media print{@page{margin:18mm}header{break-inside:avoid;border-bottom:1px solid #777;margin-bottom:1em}header p{margin:.2em 0}body{color:#111;font-size:1rem}img{max-height:90vh}}</style></head><body>${modele.innerHTML}</body></html>`;
  return { sandbox, srcdoc };
}
