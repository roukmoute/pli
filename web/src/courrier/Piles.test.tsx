import { fireEvent, render, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { fil, page } from "../../tests/fils";
import { reponseRetenue } from "../../tests/reponse-retenue";
import { annonces } from "../components/Annonces";
import type { EnAttente } from "../sync/operations";
import {
  cheminVue,
  conclurePile,
  creerPiles,
  vueDuChemin,
} from "../sync/piles";
import { creerCourrier } from "../sync/vues";
import { CommandesPile, PilesReception } from "./Piles";

afterEach(() => vi.unstubAllGlobals());

it("n’annonce pas la pile choisie au clic : le bouton dit déjà son état", () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise<Response>(() => {})),
  );
  const courrier = creerCourrier(1);
  const vue = render(() => (
    <CommandesPile courrier={courrier} fil="atelier" vue="reception" />
  ));
  const annoncer = vi.spyOn(annonces, "annoncer");
  onTestFinished(() => annoncer.mockRestore());
  const bouton = vue.getByRole("button", { name: "Mettre de côté" });
  expect(bouton.getAttribute("aria-keyshortcuts")).toBe("A");
  fireEvent.click(bouton);
  expect(annoncer).not.toHaveBeenCalled();
});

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
  expect(vue.queryByRole("alert")).toBeNull();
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
  const annoncer = vi.spyOn(annonces, "annoncer");
  onTestFinished(() => annoncer.mockRestore());
  fireEvent.keyDown(window, { key: "l" });
  await waitFor(() => expect(bouton.getAttribute("aria-pressed")).toBe("true"));
  expect(annoncer).toHaveBeenCalledWith("Ajouté à Répondre plus tard");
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

it("charge une pile au dépliage, propose de retenter et parcourt ses pages", async () => {
  const courrier = creerCourrier(1);
  const premier = reponseRetenue();
  const reponse = (lignes: ReturnType<typeof fil>[], curseur: string | null) =>
    Response.json({
      ...page(lignes, curseur),
      compte: 1,
      vue: "de_cote",
    });
  const appel = vi
    .fn()
    .mockReturnValueOnce(premier.promise)
    .mockImplementationOnce(async () =>
      reponse([fil("fil/important", 8)], "suite"),
    )
    .mockImplementationOnce(async () => reponse([fil("fil/suivant", 1)], null));
  vi.stubGlobal("fetch", appel);
  const vue = render(() => <PilesReception courrier={courrier} />);
  const piles = [...vue.container.querySelectorAll("details")];
  expect(piles.map((p) => p.querySelector("summary")?.textContent)).toEqual([
    "De côté 0",
  ]);
  expect(piles.map((p) => p.open)).toEqual([false]);
  expect(vue.container.querySelectorAll("a")).toHaveLength(0);
  expect(appel).not.toHaveBeenCalled();
  piles[0].open = true;
  await vue.findByRole("status");
  expect(vue.queryByRole("button", { name: "Réessayer" })).toBeNull();
  premier.resolve(new Response(null, { status: 503 }));
  fireEvent.click(await vue.findByRole("button", { name: "Réessayer" }));
  const lien = await vue.findByRole("link", { name: "Lettre fil/important" });
  expect(lien.getAttribute("href")).toBe("/fil/fil%2Fimportant");
  expect(JSON.parse(lien.getAttribute("state") ?? "null")).toEqual({
    retour: "/reception",
    origine: "de_cote",
  });
  expect(
    vue.getByRole("link", { name: "Ouvrir la pile" }).getAttribute("href"),
  ).toBe("/de-cote");
  fireEvent.click(
    vue.getByRole("button", { name: "Afficher les fils suivants" }),
  );
  await vue.findByRole("link", { name: "Lettre fil/suivant" });
  expect(appel.mock.calls.map(([p]) => p)).toEqual([
    "/api/v1/views/de_cote",
    "/api/v1/views/de_cote",
    "/api/v1/views/de_cote?curseur=suite",
  ]);
  piles[0].open = false;
  await waitFor(() =>
    expect(vue.container.querySelectorAll("a")).toHaveLength(0),
  );
});

it("retrouve la vue depuis le lien de la pile et les routes habituelles", () => {
  for (const [vue, chemin] of [
    ["repondre_plus_tard", "/repondre-plus-tard"],
    ["de_cote", "/de-cote"],
    ["reception", "/reception"],
    ["dossier/33", "/dossier/33"],
  ] as const) {
    expect(cheminVue(vue)).toBe(chemin);
    expect(vueDuChemin(chemin)).toBe(vue);
  }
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
  cache.corriger((p) => p, page([]));
  const reception = vi.fn(async () => {}),
    flux = vi.fn(async () => {});
  const charge = { source: { ...cache, recharger } };
  const attente = { source: { ...cache, valeur: () => undefined, recharger } };
  const actualiserFils = vi.fn(async () => {});
  await conclurePile(
    [
      ["reception", { source: { ...cache, recharger: reception } }],
      ["flux", { source: { ...cache, recharger: flux } }],
      ["de_cote", charge],
      ["repondre_plus_tard", attente],
    ],
    { actualiserFils },
    op,
    ["atelier"],
    1,
  );
  expect(recharger).toHaveBeenCalledOnce();
  expect(reception).toHaveBeenCalledOnce();
  expect(flux).not.toHaveBeenCalled();
  expect(actualiserFils).toHaveBeenCalledWith(["atelier"]);
});
