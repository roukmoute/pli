/**
 * Passage sélectionné dans le corps d’un message. Chaque élément ouvert avant un
 * point compte pour un, chaque texte pour sa longueur. Un autre éditeur du même
 * contenu retrouve ainsi le même endroit, y compris sur une ligne vide. Dans une
 * zone de texte seul, les rangs sont ceux de ses caractères.
 */
export interface Curseur {
  debut: number;
  fin: number;
}

function parcours(racine: Node) {
  return document.createTreeWalker(
    racine,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
  );
}

// Éléments ouverts et caractères qui précèdent le point dans la zone.
function rang(zone: Node, conteneur: Node, decalage: number) {
  const avant = document.createRange();
  avant.setStart(zone, 0);
  avant.setEnd(conteneur, decalage);
  const marche = parcours(avant.cloneContents());
  let total = 0;
  for (let n = marche.nextNode(); n; n = marche.nextNode())
    total += n instanceof Text ? n.length : 1;
  return total;
}

// Point situé à ce rang. Au-delà du contenu, la fin de la zone.
function point(zone: Node, cible: number): [Node, number] {
  const marche = parcours(zone);
  let reste = cible;
  for (let n = marche.nextNode(); n; n = marche.nextNode()) {
    if (n instanceof Text) {
      if (reste <= n.length) return [n, reste];
      reste -= n.length;
    } else {
      // Une ligne vide n’a pas de texte : le point se place devant son élément.
      if (!reste) {
        const devant = document.createRange();
        devant.setStartBefore(n);
        return [devant.startContainer, devant.startOffset];
      }
      reste -= 1;
    }
  }
  return [zone, zone.childNodes.length];
}

/** Passage sélectionné dans la zone, s’il s’y trouve. */
export function releverCurseur(zone: Node): Curseur | undefined {
  const selection = window.getSelection();
  if (!selection?.rangeCount) return;
  const plage = selection.getRangeAt(0);
  if (!zone.contains(plage.commonAncestorContainer)) return;
  return {
    debut: rang(zone, plage.startContainer, plage.startOffset),
    fin: rang(zone, plage.endContainer, plage.endOffset),
  };
}

/** Rend le focus à la zone et y sélectionne de nouveau le passage. */
export function placerCurseur(zone: HTMLElement, curseur: Curseur) {
  zone.focus();
  const selection = window.getSelection();
  if (selection)
    selection.setBaseAndExtent(
      ...point(zone, curseur.debut),
      ...point(zone, curseur.fin),
    );
}
