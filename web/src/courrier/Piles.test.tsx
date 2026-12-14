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
      vue: "repondre_plus_tard",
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
    "Répondre plus tard 0",
    "De côté 0",
  ]);
  expect(piles.map((p) => p.open)).toEqual([false, false]);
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
    origine: "repondre_plus_tard",
  });
  expect(
    vue.getByRole("link", { name: "Ouvrir la pile" }).getAttribute("href"),
  ).toBe("/repondre-plus-tard");
  fireEvent.click(
    vue.getByRole("button", { name: "Afficher les fils suivants" }),
  );
  await vue.findByRole("link", { name: "Lettre fil/suivant" });
  expect(appel.mock.calls.map(([p]) => p)).toEqual([
    "/api/v1/views/repondre_plus_tard",
    "/api/v1/views/repondre_plus_tard",
    "/api/v1/views/repondre_plus_tard?curseur=suite",
  ]);
  piles[0].open = false;
  await waitFor(() =>
    expect(vue.container.querySelectorAll("a")).toHaveLength(0),
  );
});

it("propose de répondre à la suite depuis « Répondre plus tard » non vide", async () => {
  const appel = vi.fn(async (url: string) =>
    Response.json({
      ...page([fil("fil/atelier", 8)]),
      compte: 1,
      vue: url.endsWith("de_cote") ? "de_cote" : "repondre_plus_tard",
    }),
  );
  vi.stubGlobal("fetch", appel);
  const [totaux, changer] = createSignal({ repondre_plus_tard: 2, de_cote: 1 });
  const vue = render(() => (
    <PilesReception courrier={creerCourrier(1)} totaux={totaux()} />
  ));
  const piles = [...vue.container.querySelectorAll("details")];
  for (const pile of piles) pile.open = true;
  await waitFor(() =>
    expect(vue.getAllByRole("link", { name: "Ouvrir la pile" })).toHaveLength(
      2,
    ),
  );
  const suite = vue.getAllByRole("link", { name: "Répondre à la suite" });
  expect(suite.map((lien) => lien.closest("details"))).toEqual([piles[0]]);
  expect(suite[0].getAttribute("href")).toBe("/repondre-plus-tard/a-la-suite");
  changer({ repondre_plus_tard: 0, de_cote: 1 });
  await waitFor(() =>
    expect(vue.queryByRole("link", { name: "Répondre à la suite" })).toBeNull(),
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
