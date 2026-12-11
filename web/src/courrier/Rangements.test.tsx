import { fireEvent, render, within } from "@solidjs/testing-library";
import { expect, it, vi } from "vitest";
import { ouvrirLesDialogues } from "../../tests/dialogue";
import catalogue from "../../tests/dossiers.json";
import type { Courrier, Dossier } from "../sync";
import { ChoixRangement } from "./Rangements";

ouvrirLesDialogues();

const { inbox, archives } = catalogue as Record<string, Dossier>;

it("explique qu’un rangement attendu pendant la coupure a perdu son dossier", () => {
  const rangements = { ranger: vi.fn(), renoncer: vi.fn() };
  const courrier = {
    dossiers: { etat: () => ({ statut: "pret", valeur: [inbox, archives] }) },
    rangements,
  } as unknown as Courrier;
  const vue = render(() => (
    <ChoixRangement
      courrier={courrier}
      demande={{
        type: "deplacer",
        vue: "reception",
        cibles: ["b"],
        disparu: true,
        enAttente: true,
        apres() {},
      }}
    />
  ));
  const dialogue = vue.getByRole("dialog", { name: "Déplacer 1 fil" });
  expect(within(dialogue).getByRole("alert").textContent).toBe(
    "Le dossier choisi pendant la coupure n’existe plus : l’action en attente n’a pas été faite. Choisissez une autre destination, ou annulez pour laisser ces fils en place.",
  );
  fireEvent.click(within(dialogue).getByRole("button", { name: "Annuler" }));
  expect(rangements.renoncer).toHaveBeenCalledOnce();
  expect(rangements.ranger).not.toHaveBeenCalled();
});
