import { fireEvent, render, waitFor } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { expect, it, vi } from "vitest";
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

// Quatre lignes qui partagent une sélection, comme dans une liste.
function quatreLignes() {
  const selection = creerSelection(async () => []);
  const ouvrir = vi.fn();
  const ids = ["a", "b", "c", "d"];
  const vue = render(() => (
    <ul>
      {ids.map((id) => (
        <Ligne
          fil={{ ...fil(1), id, objet: `Objet ${id}` }}
          focus={() => {}}
          ouvrir={ouvrir}
          selection={selection}
          glisser={() => {}}
        />
      ))}
    </ul>
  ));
  const cases = ids.map((id) =>
    vue.getByRole("checkbox", { name: `Sélectionner Objet ${id}` }),
  );
  const lignes = ids.map((id) =>
    vue.getByRole("button", { name: new RegExp(`Objet ${id}`) }),
  );
  const choisis = () => {
    flush();
    return [...selection.choisis()].sort();
  };
  return { cases, lignes, ouvrir, choisis };
}

it("Maj+clic sur un avatar coche la plage depuis la dernière ligne touchée", async () => {
  const { cases, choisis } = quatreLignes();
  fireEvent.click(cases[0]);
  expect(choisis()).toEqual(["a"]);
  fireEvent.click(cases[2], { shiftKey: true });
  expect(choisis()).toEqual(["a", "b", "c"]);
  // Les cases suivent la sélection, la case cliquée comprise.
  await waitFor(() =>
    expect(cases.map((c) => (c as HTMLInputElement).checked)).toEqual([
      true,
      true,
      true,
      false,
    ]),
  );
  // Maj+clic sur une case déjà cochée la garde cochée, avec sa plage.
  fireEvent.click(cases[1], { shiftKey: true });
  expect(choisis()).toEqual(["a", "b"]);
  await waitFor(() =>
    expect(cases.map((c) => (c as HTMLInputElement).checked)).toEqual([
      true,
      true,
      false,
      false,
    ]),
  );
  fireEvent.click(cases[2], { shiftKey: true });
  // Un clic simple décoche toujours la seule ligne cliquée.
  fireEvent.click(cases[1]);
  expect(choisis()).toEqual(["a", "c"]);
});

it("Ctrl, Cmd ou Maj+clic sur une ligne la coche sans ouvrir le fil", () => {
  const { lignes, ouvrir, choisis } = quatreLignes();
  fireEvent.click(lignes[1], { ctrlKey: true });
  expect(choisis()).toEqual(["b"]);
  fireEvent.click(lignes[3], { shiftKey: true });
  expect(choisis()).toEqual(["b", "c", "d"]);
  fireEvent.click(lignes[3], { metaKey: true });
  expect(choisis()).toEqual(["b", "c"]);
  expect(ouvrir).not.toHaveBeenCalled();
  fireEvent.click(lignes[0]);
  expect(ouvrir).toHaveBeenCalledTimes(1);
});

it("Maj+clic ne surligne pas le texte des lignes traversées", () => {
  const { lignes, cases } = quatreLignes();
  for (const cible of [lignes[2], cases[2].closest("label") as HTMLElement]) {
    expect(fireEvent.mouseDown(cible, { shiftKey: true })).toBe(false);
    expect(fireEvent.mouseDown(cible)).toBe(true);
  }
});
