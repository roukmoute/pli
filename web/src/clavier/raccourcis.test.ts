import { afterEach, describe, expect, it, vi } from "vitest";
import {
  creerClavier,
  estSaisie,
  nomsDePression,
  RACCOURCIS,
} from "./raccourcis";

const touche = (
  cible: EventTarget,
  key: string,
  options: KeyboardEventInit = {},
) =>
  cible.dispatchEvent(
    new KeyboardEvent("keydown", {
      key,
      bubbles: true,
      cancelable: true,
      ...options,
    }),
  );

function element(html: string) {
  document.body.innerHTML = html;
  return document.body.firstElementChild as HTMLElement;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("Reconnaître un champ de saisie", () => {
  it.each([
    ['<input type="text">', true],
    ['<input type="search">', true],
    ["<input>", true],
    ["<textarea></textarea>", true],
    ["<select></select>", true],
    ['<input type="checkbox">', false],
    ['<input type="radio">', false],
    ['<input type="submit">', false],
    ["<button>Envoyer</button>", false],
    ['<div contenteditable="false">Lettre</div>', false],
    ["<a href='/'>Lien</a>", false],
  ])("%s : %s", (html, attendu) => {
    expect(estSaisie(element(html))).toBe(attendu);
  });

  it("voit le champ éditable autour du paragraphe qui reçoit la touche", () => {
    const editeur = element(
      '<div contenteditable="true"><p><b>réu</b>nion</p></div>',
    );
    expect(estSaisie(editeur.querySelector("b"))).toBe(true);
    expect(estSaisie(element('<div contenteditable=""><p>a</p></div>'))).toBe(
      true,
    );
  });

  it("ne voit aucun champ hors d’un élément", () => {
    expect(estSaisie(null)).toBe(false);
    expect(estSaisie(window)).toBe(false);
    expect(estSaisie(document.createTextNode("r"))).toBe(false);
  });
});

describe("Répartir les raccourcis", () => {
  function banc() {
    const clavier = creerClavier(window);
    return { clavier, cible: element("<button>Ligne</button>") };
  }

  it("donne la touche, minuscule ou majuscule, à l’action liée et retient le geste du navigateur", () => {
    const { clavier, cible } = banc();
    const menu = vi.fn();
    clavier.lier("menu", menu);
    expect(touche(cible, "h")).toBe(false);
    expect(touche(cible, "H", { shiftKey: true })).toBe(false);
    expect(menu).toHaveBeenCalledTimes(2);
    clavier.arreter();
  });

  it("reconnaît chaque touche d’un même raccourci, ponctuation comprise", () => {
    const { clavier, cible } = banc();
    const recherche = vi.fn();
    const aide = vi.fn();
    clavier.lier("recherche", recherche);
    clavier.lier("aide", aide);
    touche(cible, "s");
    touche(cible, "/", { shiftKey: true });
    touche(cible, "?", { shiftKey: true });
    expect(recherche).toHaveBeenCalledTimes(2);
    expect(aide).toHaveBeenCalledTimes(1);
    clavier.arreter();
  });

  it("laisse passer une touche sans action, sans erreur", () => {
    const { clavier, cible } = banc();
    expect(touche(cible, "r")).toBe(true);
    expect(touche(cible, "q")).toBe(true);
    expect(touche(cible, "")).toBe(true);
    clavier.arreter();
  });

  it("laisse le texte aux champs de saisie et les combinaisons au navigateur", () => {
    const { clavier } = banc();
    const repondre = vi.fn();
    clavier.lier("repondre", repondre);
    const champ = element('<input type="text">');
    expect(touche(champ, "r")).toBe(true);
    const corps = element('<div contenteditable="true"><p>réu</p></div>');
    expect(touche(corps.querySelector("p") as Element, "r")).toBe(true);
    const cible = element("<button>Ligne</button>");
    for (const modificateur of ["ctrlKey", "metaKey", "altKey"])
      expect(touche(cible, "r", { [modificateur]: true })).toBe(true);
    expect(touche(cible, "r", { isComposing: true })).toBe(true);
    expect(repondre).not.toHaveBeenCalled();
    // Une case cochée ne retient pas le texte : le raccourci y vaut.
    expect(touche(element('<input type="checkbox">'), "r")).toBe(false);
    expect(repondre).toHaveBeenCalledTimes(1);
    clavier.arreter();
  });

  it("ignore une touche déjà traitée par l’élément qui l’a reçue", () => {
    const { clavier, cible } = banc();
    const retour = vi.fn();
    clavier.lier("retour", retour);
    cible.addEventListener("keydown", (e) => e.preventDefault());
    touche(cible, "Escape");
    expect(retour).not.toHaveBeenCalled();
    clavier.arreter();
  });

  it("ne répète que les gestes faits pour durer", () => {
    const { clavier, cible } = banc();
    const suivant = vi.fn();
    const repondre = vi.fn();
    clavier.lier("suivant", suivant);
    clavier.lier("repondre", repondre);
    touche(cible, "j", { repeat: true });
    touche(cible, "ArrowDown", { repeat: true });
    expect(touche(cible, "r", { repeat: true })).toBe(true);
    expect(suivant).toHaveBeenCalledTimes(2);
    expect(repondre).not.toHaveBeenCalled();
    clavier.arreter();
  });

  it("se tait sous une boîte de dialogue, sauf pour fermer le menu", () => {
    const { clavier, cible } = banc();
    const menu = vi.fn();
    const ecrire = vi.fn();
    clavier.lier("menu", menu);
    clavier.lier("ecrire", ecrire);
    const dialogue = document.createElement("dialog");
    dialogue.setAttribute("open", "");
    document.body.append(dialogue);
    expect(touche(cible, "c")).toBe(true);
    expect(touche(cible, "h")).toBe(false);
    expect(ecrire).not.toHaveBeenCalled();
    expect(menu).toHaveBeenCalledTimes(1);
    dialogue.removeAttribute("open");
    touche(cible, "c");
    expect(ecrire).toHaveBeenCalledTimes(1);
    clavier.arreter();
  });

  it("confie la touche au dernier écran lié, puis au précédent quand il se retire", () => {
    const { clavier, cible } = banc();
    const liste = vi.fn();
    const fil = vi.fn();
    clavier.lier("suivant", liste);
    const retirer = clavier.lier("suivant", fil);
    touche(cible, "j");
    expect(fil).toHaveBeenCalledTimes(1);
    expect(liste).not.toHaveBeenCalled();
    retirer();
    retirer();
    touche(cible, "j");
    expect(liste).toHaveBeenCalledTimes(1);
    expect(fil).toHaveBeenCalledTimes(1);
    clavier.arreter();
    touche(cible, "j");
    expect(liste).toHaveBeenCalledTimes(1);
  });

  it("retire la bonne action quand la même est liée deux fois", () => {
    const { clavier, cible } = banc();
    const action = vi.fn();
    const autre = vi.fn();
    const premier = clavier.lier("selectionner", action);
    clavier.lier("selectionner", autre);
    clavier.lier("selectionner", action);
    premier();
    touche(cible, "x");
    expect(autre).toHaveBeenCalledTimes(1);
    expect(action).not.toHaveBeenCalled();
    clavier.arreter();
  });
});

describe("Reconnaître Maj, Ctrl et Cmd", () => {
  function banc() {
    const clavier = creerClavier(window);
    return { clavier, cible: element("<button>Ligne</button>") };
  }

  it("donne Maj+flèche à l’extension liée, sinon au parcours de la flèche seule", () => {
    const { clavier, cible } = banc();
    const suivant = vi.fn();
    const etendre = vi.fn();
    clavier.lier("suivant", suivant);
    expect(touche(cible, "ArrowDown", { shiftKey: true })).toBe(false);
    expect(suivant).toHaveBeenCalledTimes(1);
    const retirer = clavier.lier("etendreSuivant", etendre);
    touche(cible, "ArrowDown", { shiftKey: true });
    touche(cible, "J", { shiftKey: true });
    expect(etendre).toHaveBeenCalledTimes(2);
    // Sans Maj, la flèche parcourt toujours la liste.
    touche(cible, "ArrowDown");
    expect(suivant).toHaveBeenCalledTimes(2);
    retirer();
    clavier.arreter();
  });

  it("donne Ctrl ou Cmd+A à la sélection de tout, et laisse au navigateur les autres combinaisons", () => {
    const { clavier, cible } = banc();
    const tout = vi.fn();
    const menu = vi.fn();
    clavier.lier("toutSelectionner", tout);
    clavier.lier("menu", menu);
    expect(touche(cible, "a", { ctrlKey: true })).toBe(false);
    expect(touche(cible, "a", { metaKey: true })).toBe(false);
    expect(tout).toHaveBeenCalledTimes(2);
    // A seul n’est pas Ctrl+A, et Ctrl+H n’ouvre pas le menu.
    expect(touche(cible, "a")).toBe(true);
    expect(touche(cible, "h", { ctrlKey: true })).toBe(true);
    expect(touche(cible, "c", { metaKey: true })).toBe(true);
    expect(tout).toHaveBeenCalledTimes(2);
    expect(menu).not.toHaveBeenCalled();
    clavier.arreter();
  });

  it("nomme une pression du plus précis au plus large", () => {
    const pression = (key: string, options: KeyboardEventInit = {}) =>
      nomsDePression(new KeyboardEvent("keydown", { key, ...options }));
    expect(pression("a", { ctrlKey: true, shiftKey: true })).toEqual(["mod+a"]);
    expect(pression("A", { shiftKey: true })).toEqual(["shift+a", "a"]);
    expect(pression("?", { shiftKey: true })).toEqual(["shift+?", "?"]);
    expect(pression("Escape")).toEqual(["escape"]);
  });
});

describe("Déclarer les raccourcis", () => {
  it("donne à chaque touche un seul raccourci par lieu, écrit en minuscules", () => {
    const touches = Object.values(RACCOURCIS).flatMap((r) =>
      r.touches.map((t) => `${r.lieu} ${t}`),
    );
    expect(new Set(touches).size).toBe(touches.length);
    for (const t of touches) expect(t).toBe(t.toLowerCase());
  });
});
