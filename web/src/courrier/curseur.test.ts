import { afterEach, expect, it, vi } from "vitest";
import { type Curseur, placerCurseur, releverCurseur } from "./curseur";

const REPONSE =
  "<p>Entendu, à samedi.</p><p><br></p><p>Léa a écrit :</p><blockquote><p>Texte</p></blockquote>";

function zone(html: string) {
  const div = document.createElement("div");
  div.setAttribute("contenteditable", "true");
  div.innerHTML = html;
  document.body.append(div);
  return div;
}

function selection() {
  return window.getSelection() as Selection;
}

function texte(element: Element | null) {
  return element?.firstChild as Text;
}

// Relève le passage dans un éditeur, puis le replace dans un autre éditeur du même HTML.
function transporter(source: HTMLElement) {
  const curseur = releverCurseur(source) as Curseur;
  const cible = zone(source.innerHTML);
  placerCurseur(cible, curseur);
  return { curseur, cible };
}

afterEach(() => {
  vi.restoreAllMocks();
  selection().removeAllRanges();
  document.body.replaceChildren();
});

it("garde le curseur à la fin du texte saisi, devant le paragraphe suivant", () => {
  const source = zone(REPONSE);
  const saisie = texte(source.querySelector("p"));
  selection().collapse(saisie, saisie.length);
  const { curseur, cible } = transporter(source);
  // Le paragraphe ouvert compte pour un, ses dix-huit caractères suivent.
  expect(curseur).toEqual({ debut: 19, fin: 19 });
  expect(document.activeElement).toBe(cible);
  expect(selection().anchorNode).toBe(texte(cible.querySelector("p")));
  expect(selection().anchorOffset).toBe(18);
  expect(selection().isCollapsed).toBe(true);
});

it("retrouve une ligne vide entre deux paragraphes", () => {
  const source = zone(REPONSE);
  const [, vide] = source.querySelectorAll("p");
  selection().collapse(vide, 0);
  const { curseur, cible } = transporter(source);
  expect(curseur).toEqual({ debut: 20, fin: 20 });
  expect(selection().anchorNode).toBe(cible.querySelectorAll("p")[1]);
  expect(selection().anchorOffset).toBe(0);
});

it("place le curseur dans la première ligne vide, devant le texte cité", () => {
  const source = zone("<p><br></p><p>Léa a écrit :</p>");
  selection().collapse(source.querySelector("p") as Node, 0);
  const { curseur, cible } = transporter(source);
  expect(curseur).toEqual({ debut: 1, fin: 1 });
  expect(selection().anchorNode).toBe(cible.querySelector("p"));
  expect(selection().anchorOffset).toBe(0);
});

it("reprend un passage qui couvre deux paragraphes", () => {
  const source = zone(REPONSE);
  const [saisie, , citation] = [...source.querySelectorAll("p")].map(texte);
  selection().setBaseAndExtent(saisie, 9, citation, 3);
  expect(selection().toString()).toBe("à samedi.Léa");
  const { curseur, cible } = transporter(source);
  // La ligne vide compte son paragraphe et son saut de ligne.
  expect(curseur).toEqual({ debut: 10, fin: 25 });
  expect(selection().toString()).toBe("à samedi.Léa");
  expect(selection().anchorNode).toBe(texte(cible.querySelector("p")));
  expect(selection().anchorOffset).toBe(9);
  expect(selection().focusOffset).toBe(3);
});

it("additionne les morceaux d’un texte découpé par la saisie", () => {
  const source = zone("<p></p><p>Fin</p>");
  const paragraphe = source.querySelector("p") as HTMLElement;
  paragraphe.append("Enten", "du.");
  selection().collapse(paragraphe.childNodes[1], 2);
  const { curseur, cible } = transporter(source);
  expect(curseur).toEqual({ debut: 8, fin: 8 });
  // L’autre éditeur ne lit qu’un seul texte : le curseur y suit « Entendu ».
  expect(selection().anchorNode).toBe(texte(cible.querySelector("p")));
  expect(selection().anchorOffset).toBe(7);
});

it("ne relève rien sans sélection ou hors de la zone", () => {
  const source = zone(REPONSE);
  expect(releverCurseur(source)).toBeUndefined();
  const ailleurs = zone("<p>Ailleurs</p>");
  selection().collapse(texte(ailleurs.querySelector("p")), 3);
  expect(releverCurseur(source)).toBeUndefined();
  vi.spyOn(window, "getSelection").mockReturnValue(null);
  expect(releverCurseur(ailleurs)).toBeUndefined();
});

it("place le curseur au bout de la zone au-delà de son contenu", () => {
  const cible = zone(REPONSE);
  placerCurseur(cible, { debut: 999, fin: 999 });
  expect(selection().anchorNode).toBe(cible);
  expect(selection().anchorOffset).toBe(cible.childNodes.length);
  // Sans sélection disponible, la zone reçoit quand même le focus.
  selection().removeAllRanges();
  (document.activeElement as HTMLElement).blur();
  vi.spyOn(window, "getSelection").mockReturnValue(null);
  placerCurseur(cible, { debut: 0, fin: 0 });
  expect(document.activeElement).toBe(cible);
});
