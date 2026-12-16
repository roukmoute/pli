import { flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { creerSelection } from "../sync/selection";
import { lierLignes, voisine } from "./lignes";
import { type Clavier, creerClavier, type NomRaccourci } from "./raccourcis";

const touche = (
  key: string,
  cible: EventTarget = document.body,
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

// Trois lignes de liste, chacune avec sa case, son bouton et son étoile.
function liste() {
  document.body.innerHTML = `
    <h1 tabindex="-1">Réception</h1>
    <ul>
      ${["a", "b", "c"]
        .map(
          (id) => `<li>
            <label><input type="checkbox" aria-label="Choisir ${id}"></label>
            <button data-fil="${id}">Fil ${id}</button>
            <button aria-label="Étoile ${id}">☆</button>
          </li>`,
        )
        .join("")}
    </ul>`;
  const lignes = Array.from(
    document.querySelectorAll<HTMLElement>("[data-fil]"),
  );
  return { zone: document.body, lignes };
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("Trouver la ligne voisine", () => {
  it("part de la première ligne quand le focus est hors de la liste", () => {
    const { lignes } = liste();
    expect(voisine(lignes, document.querySelector("h1"), 1)).toBe(lignes[0]);
    expect(voisine(lignes, null, -1)).toBe(lignes[0]);
  });

  it("avance ou recule d’une ligne, depuis le bouton, la case ou l’étoile", () => {
    const { lignes } = liste();
    expect(voisine(lignes, lignes[1], 1)).toBe(lignes[2]);
    expect(voisine(lignes, lignes[1], -1)).toBe(lignes[0]);
    const case_b = document.querySelector('[aria-label="Choisir b"]');
    expect(voisine(lignes, case_b, 1)).toBe(lignes[2]);
    const etoile = document.querySelector('[aria-label="Étoile a"]');
    expect(voisine(lignes, etoile, 1)).toBe(lignes[1]);
  });

  it("s’arrête aux bords de la liste", () => {
    const { lignes } = liste();
    expect(voisine(lignes, lignes[2], 1)).toBeUndefined();
    expect(voisine(lignes, lignes[0], -1)).toBeUndefined();
    expect(voisine([], null, 1)).toBeUndefined();
  });
});

describe("Parcourir et cocher au clavier", () => {
  it("J, K et les flèches déplacent le focus de ligne en ligne", () => {
    const { zone, lignes } = liste();
    const clavier = creerClavier(window);
    lierLignes(() => zone, "[data-fil]", clavier);
    touche("j");
    expect(document.activeElement).toBe(lignes[0]);
    touche("j", lignes[0]);
    touche("ArrowDown", lignes[1]);
    expect(document.activeElement).toBe(lignes[2]);
    // Au bout de la liste, le focus reste sur la dernière ligne.
    touche("j", lignes[2]);
    expect(document.activeElement).toBe(lignes[2]);
    touche("k", lignes[2]);
    touche("ArrowUp", lignes[1]);
    expect(document.activeElement).toBe(lignes[0]);
    clavier.arreter();
  });

  it("X coche puis décoche la ligne au focus, comme un clic sur sa case", () => {
    const { zone, lignes } = liste();
    const clavier = creerClavier(window);
    lierLignes(() => zone, "[data-fil]", clavier);
    const case_b = document.querySelector<HTMLInputElement>(
      '[aria-label="Choisir b"]',
    );
    const coche = vi.fn();
    case_b?.addEventListener("change", coche);
    lignes[1].focus();
    touche("x", lignes[1]);
    expect(case_b?.checked).toBe(true);
    expect(coche).toHaveBeenCalledTimes(1);
    // Depuis sa propre case, X coche encore la même ligne.
    case_b?.focus();
    touche("x", case_b as HTMLElement);
    expect(case_b?.checked).toBe(false);
    clavier.arreter();
  });

  it("X ne coche rien sans ligne au focus, et les raccourcis se retirent", () => {
    const { zone } = liste();
    const clavier = creerClavier(window);
    const retirer = lierLignes(() => zone, "[data-fil]", clavier);
    expect(touche("x")).toBe(false);
    expect(
      Array.from(
        document.querySelectorAll<HTMLInputElement>("input[type=checkbox]"),
      ).some((c) => c.checked),
    ).toBe(false);
    retirer();
    expect(touche("j")).toBe(true);
    expect(document.activeElement).toBe(document.body);
    clavier.arreter();
  });

  it("X laisse sans erreur une ligne sans case, ou hors d’une liste", () => {
    document.body.innerHTML = `
      <ul><li><button data-fil="a">Fil a</button></li></ul>
      <button data-fil="b">Fil b</button>`;
    // Les actions sont appelées directement : une erreur remonte jusqu’au test.
    const actions = new Map<NomRaccourci, () => void>();
    const direct: Clavier = {
      lier(nom, action) {
        actions.set(nom, action);
        return () => actions.delete(nom);
      },
      arreter() {},
    };
    lierLignes(() => document.body, "[data-fil]", direct);
    for (const id of ["a", "b"]) {
      document.querySelector<HTMLElement>(`[data-fil="${id}"]`)?.focus();
      expect(() => actions.get("selectionner")?.()).not.toThrow();
    }
  });

  it("ne trouve aucune ligne dans une zone absente", () => {
    const clavier = creerClavier(window);
    lierLignes(() => undefined, "[data-fil]", clavier);
    expect(touche("j")).toBe(false);
    expect(document.activeElement).toBe(document.body);
    clavier.arreter();
  });
});

describe("Étendre la sélection au clavier", () => {
  function banc() {
    const { zone, lignes } = liste();
    const clavier = creerClavier(window);
    const selection = creerSelection(vi.fn());
    const retirer = lierLignes(() => zone, "[data-fil]", clavier, selection);
    const choisis = () => {
      flush();
      return [...selection.choisis()].sort();
    };
    return { lignes, clavier, selection, retirer, choisis };
  }

  it("Maj+J et Maj+flèche cochent la plage et suivent le focus ; Maj+K la réduit", () => {
    const { lignes, clavier, choisis } = banc();
    lignes[0].focus();
    expect(touche("J", lignes[0], { shiftKey: true })).toBe(false);
    expect(choisis()).toEqual(["a", "b"]);
    expect(document.activeElement).toBe(lignes[1]);
    touche("ArrowDown", lignes[1], { shiftKey: true });
    expect(choisis()).toEqual(["a", "b", "c"]);
    touche("K", lignes[2], { shiftKey: true });
    expect(choisis()).toEqual(["a", "b"]);
    expect(document.activeElement).toBe(lignes[1]);
    clavier.arreter();
  });

  it("Ctrl ou Cmd+A coche toutes les lignes, Échap vide la sélection", () => {
    const { clavier, choisis, retirer } = banc();
    expect(touche("a", document.body, { ctrlKey: true })).toBe(false);
    expect(choisis()).toEqual(["a", "b", "c"]);
    expect(touche("Escape")).toBe(false);
    expect(choisis()).toEqual([]);
    // Retirés avec la liste, Ctrl+A et Échap rendent la main au navigateur.
    retirer();
    expect(touche("a", document.body, { metaKey: true })).toBe(true);
    expect(touche("Escape")).toBe(true);
    clavier.arreter();
  });

  it("n’étend rien sans ligne au focus ni au-delà de la dernière, sans erreur", () => {
    liste();
    const actions = new Map<NomRaccourci, () => void>();
    const direct: Clavier = {
      lier(nom, action) {
        actions.set(nom, action);
        return () => actions.delete(nom);
      },
      arreter() {},
    };
    const selection = creerSelection(vi.fn());
    lierLignes(() => document.body, "[data-fil]", direct, selection);
    expect(() => actions.get("etendreSuivant")?.()).not.toThrow();
    document.querySelector<HTMLElement>('[data-fil="c"]')?.focus();
    expect(() => actions.get("etendreSuivant")?.()).not.toThrow();
    document.querySelector<HTMLElement>('[data-fil="a"]')?.focus();
    expect(() => actions.get("etendrePrecedent")?.()).not.toThrow();
    flush();
    expect([...selection.choisis()]).toEqual([]);
  });

  it("laisse Ctrl+A, Maj+J et Échap au champ de saisie qui les reçoit", () => {
    const { clavier, choisis } = banc();
    const champ = document.createElement("input");
    document.body.append(champ);
    champ.focus();
    expect(touche("a", champ, { ctrlKey: true })).toBe(true);
    expect(touche("J", champ, { shiftKey: true })).toBe(true);
    expect(touche("Escape", champ)).toBe(true);
    expect(choisis()).toEqual([]);
    expect(document.activeElement).toBe(champ);
    clavier.arreter();
  });

  it("sans sélection, Maj+J parcourt la liste comme J", () => {
    const { zone, lignes } = liste();
    const clavier = creerClavier(window);
    lierLignes(() => zone, "[data-fil]", clavier);
    lignes[0].focus();
    touche("J", lignes[0], { shiftKey: true });
    expect(document.activeElement).toBe(lignes[1]);
    expect(touche("a", document.body, { ctrlKey: true })).toBe(true);
    clavier.arreter();
  });
});
