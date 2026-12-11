import { beforeAll } from "vitest";

/**
 * jsdom fournit HTMLDialogElement sans l’ouverture modale native du navigateur : le
 * fichier de test qui l’appelle ouvre ses fenêtres comme un navigateur. Chaque fichier
 * de test a son propre document, que cet ajout ne dépasse pas.
 */
export function ouvrirLesDialogues() {
  beforeAll(() => {
    const prototypeDialogue: { showModal?: unknown } =
      HTMLDialogElement.prototype;
    if (!prototypeDialogue.showModal)
      Object.assign(prototypeDialogue, {
        showModal(this: HTMLDialogElement) {
          this.open = true;
        },
      });
  });
}
