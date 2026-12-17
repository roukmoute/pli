import { render } from "@solidjs/testing-library";
import { expect, it } from "vitest";
import type { Contenu } from "../sync/lecture";
import { Rendu } from "./Message";

const contenu: Contenu = {
  html: "<p>Reçu de décembre</p>",
  images: [],
  pieces: [{ nom: "recu.pdf", mime: "application/pdf", taille: 9 }],
};

it.each([
  [false, 1],
  [true, 0],
])("en aperçu (%s), une lettre montre %i fois ses pièces", (apercu, pieces) => {
  const vue = render(() => (
    <Rendu id="1-1-1" contenu={contenu} apercu={apercu} />
  ));
  expect(vue.queryAllByText("recu.pdf").length > 0 ? 1 : 0).toBe(pieces);
});
