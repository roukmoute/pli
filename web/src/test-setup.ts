import { cleanup } from "@solidjs/testing-library";
import { afterEach } from "vitest";
import { reglerReprisesReseau } from "./sync/api";

// jsdom ne sait pas fermer une boîte de dialogue : la fermeture se contente ici de
// retirer son ouverture. Les tests en environnement Node n’ont pas de document.
if (typeof HTMLDialogElement !== "undefined")
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };

afterEach(cleanup);

// Les tests modèlent une requête coupée comme déjà échouée : sans nouvelle tentative.
// Celui de `sync/api.ts` rétablit les pauses du navigateur.
reglerReprisesReseau([]);
