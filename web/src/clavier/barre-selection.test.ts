import { expect, it, vi } from "vitest";
import { ACTIONS_SELECTION, lierBarreSelection } from "./barre-selection";

function clavierFactice() {
  const actions = new Map<string, () => void>();
  return {
    actions,
    lier(nom: string, action: () => void) {
      actions.set(nom, action);
      return () => actions.delete(nom);
    },
  };
}

it("clique le bouton de chaque raccourci de la barre, et rien quand il manque", () => {
  const cible = clavierFactice();
  const barre = document.createElement("div");
  barre.innerHTML = '<button data-raccourci="deCoteSelection">De côté</button>';
  const clic = vi.fn();
  barre.querySelector("button")?.addEventListener("click", clic);
  let montee: HTMLElement | undefined = barre;
  const retirer = lierBarreSelection(() => montee, cible);
  expect([...cible.actions.keys()]).toEqual([...ACTIONS_SELECTION]);
  cible.actions.get("deCoteSelection")?.();
  expect(clic).toHaveBeenCalledTimes(1);
  // Sans son bouton, comme sans barre montée, un raccourci ne fait rien.
  expect(() => cible.actions.get("archiverSelection")?.()).not.toThrow();
  montee = undefined;
  expect(() => cible.actions.get("deCoteSelection")?.()).not.toThrow();
  expect(clic).toHaveBeenCalledTimes(1);
  retirer();
  expect(cible.actions.size).toBe(0);
});
