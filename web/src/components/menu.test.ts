import { flush } from "solid-js";
import { expect, it } from "vitest";
import { creerMenu } from "./menu";

it("se replie quand le focus part ailleurs, et par Échap même sans bouton", () => {
  const menu = creerMenu();
  const groupe = document.createElement("div");
  const dedans = document.createElement("button");
  groupe.append(dedans);
  const ailleurs = document.createElement("button");
  const quitter = (vers: Node | null) =>
    menu.quitter({
      relatedTarget: vers,
      currentTarget: groupe,
    } as unknown as FocusEvent & { currentTarget: HTMLElement });
  menu.basculer();
  flush();
  // Le focus passe dans le groupe, ou quitte la page : le menu reste ouvert.
  quitter(dedans);
  quitter(null);
  flush();
  expect(menu.ouvert()).toBe(true);
  quitter(ailleurs);
  flush();
  expect(menu.ouvert()).toBe(false);
  // Échap le replie, même sans bouton où rendre le focus.
  menu.basculer();
  flush();
  const echap = new KeyboardEvent("keydown", {
    key: "Escape",
    cancelable: true,
  });
  expect(() => menu.clavier(echap)).not.toThrow();
  flush();
  expect(menu.ouvert()).toBe(false);
  expect(echap.defaultPrevented).toBe(true);
});
