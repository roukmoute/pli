import { render } from "@solidjs/testing-library";
import { expect, it } from "vitest";
import type { Fil } from "../sync";
import { creerSelection } from "../sync/selection";
import { Ligne } from "./Ligne";

const fil = (nombre_messages: number): Fil => ({
  id: `fil-${nombre_messages}`,
  objet: "Arrivée du premier lot",
  expediteur: { nom: "Bob", adresse: "bob@recette.test" },
  extrait: "Les pièces bleues sont arrivées.",
  date: 1735689600,
  nombre_messages,
  non_lu: false,
  etoile: false,
  piece_jointe: false,
  repondu: false,
  transfere: false,
});

it.each([
  [1, "1 message"],
  [2, "2 messages"],
])(
  "annonce le nombre de lettres du fil au singulier ou au pluriel (%i)",
  (nombre, attendu) => {
    const vue = render(() => (
      <ul>
        <Ligne
          fil={fil(nombre)}
          focus={() => {}}
          ouvrir={() => {}}
          selection={creerSelection(async () => [])}
          glisser={() => {}}
        />
      </ul>
    ));
    const ligne = vue.getByRole("button", { name: /Arrivée du premier lot/ });
    expect(ligne.textContent).toContain(attendu);
    expect(ligne.textContent).not.toContain(`${attendu}s`);
  },
);
