import { createSignal } from "solid-js";

/**
 * Menu déroulant attaché à un bouton. Échap le replie et rend le focus au bouton ; le
 * focus parti hors du groupe le replie aussi. Un clic qui ne donne le focus à rien, comme
 * sur Safari, le laisse ouvert : le choix cliqué reste là pour recevoir le clic.
 */
export function creerMenu() {
  const [ouvert, deplier] = createSignal(false);
  let bouton: HTMLElement | undefined;
  return {
    ouvert,
    /** Bouton qui ouvre le menu, où revient le focus. */
    bouton(element: HTMLElement) {
      bouton = element;
    },
    basculer: () => deplier(!ouvert()),
    fermer: () => deplier(false),
    clavier(e: KeyboardEvent) {
      if (e.key !== "Escape" || !ouvert()) return;
      e.preventDefault();
      deplier(false);
      bouton?.focus();
    },
    quitter(e: FocusEvent & { currentTarget: HTMLElement }) {
      const vers = e.relatedTarget as Node | null;
      if (vers && !e.currentTarget.contains(vers)) deplier(false);
    },
  };
}
