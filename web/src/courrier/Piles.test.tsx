import { fireEvent, render, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { reponseRetenue } from "../../tests/reponse-retenue";
import type { EnAttente } from "../sync/operations";
import { conclurePile, creerPiles } from "../sync/piles";
import { creerCourrier } from "../sync/vues";
import { CommandesPile } from "./Piles";

afterEach(() => vi.unstubAllGlobals());

it("respecte la saisie et les modificateurs, puis annule une marque refusée", async () => {
  const retenue = reponseRetenue();
  const appel = vi.fn(() => retenue.promise);
  vi.stubGlobal("fetch", appel);
  const courrier = creerCourrier(1);
  const vue = render(() => (
    <>
      <input aria-label="Texte" />
      <CommandesPile courrier={courrier} fil="atelier" vue="reception" />
    </>
  ));
  const champ = vue.getByLabelText("Texte");
  const bouton = vue.getByRole("button", { name: "Répondre plus tard" });
  fireEvent.keyDown(champ, { key: "l" });
  for (const modif of [
    { altKey: true },
    { metaKey: true },
    { ctrlKey: true },
    { repeat: true },
    { isComposing: true },
  ]) {
    fireEvent.keyDown(window, { key: "l", ...modif });
  }
  fireEvent.keyDown(window, { key: "k" });
  expect(appel).not.toHaveBeenCalled();
  fireEvent.keyDown(window, { key: "l" });
  await waitFor(() => expect(bouton.getAttribute("aria-pressed")).toBe("true"));
  fireEvent.keyDown(window, { key: "a" });
  expect(appel).toHaveBeenCalledTimes(1);
  retenue.resolve(
    Response.json({
      type: "marquer_pile",
      id: "1",
      etat: "refusee",
      revision: 1,
      resultats: [{ id: "atelier", etat: "absent" }],
    }),
  );
  await vue.findByRole("alert");
  expect(bouton.getAttribute("aria-pressed")).toBe("false");
  vue.unmount();
  fireEvent.keyDown(window, { key: "a" });
  expect(appel).toHaveBeenCalledTimes(1);
});

it("projette seulement les intentions du fil puis relit la réception et les piles déjà ouvertes", async () => {
  const op: EnAttente = {
    id: "pose",
    vue: "flux",
    type: "marquer_pile",
    pile: "de_cote",
    cibles: ["atelier"],
  };
  const intentions: EnAttente[] = [op];
  const envoi = vi.fn(async () => [] as string[]);
  const piles = creerPiles({
    enAttente: createSignal<readonly EnAttente[]>(intentions)[0],
    lancer: envoi,
  });
  expect(piles.marque("atelier")).toBe("de_cote");
  expect(piles.marque("autre", "repondre_plus_tard")).toBe(
    "repondre_plus_tard",
  );
  intentions.push({ ...op, type: "retirer_pile", pile: "repondre_plus_tard" });
  expect(piles.marque("atelier")).toBe("de_cote");
  intentions.push({ ...op, type: "retirer_pile" });
  expect(piles.marque("atelier")).toBeUndefined();
  await piles.changer("flux", "atelier", "de_cote", true);
  expect(envoi).toHaveBeenCalledWith({
    vue: "flux",
    type: "retirer_pile",
    cibles: ["atelier"],
    pile: "de_cote",
  });
  const courrier = creerCourrier(1);
  const recharger = vi.fn(async () => {});
  const cache = courrier.obtenirVue("reception").source;
  const { page } = await import("../../tests/fils");
  cache.corriger((p) => p, page([]));
  const charge = { source: { ...cache, recharger } };
  const attente = { source: { ...cache, valeur: () => undefined, recharger } };
  const actualiserFils = vi.fn(async () => {});
  await conclurePile(
    [
      ["reception", charge],
      ["flux", charge],
      ["de_cote", charge],
      ["repondre_plus_tard", attente],
    ],
    { actualiserFils },
    op,
    ["atelier"],
    1,
  );
  expect(recharger).toHaveBeenCalledTimes(2);
  expect(actualiserFils).toHaveBeenCalledWith(["atelier"]);
});
