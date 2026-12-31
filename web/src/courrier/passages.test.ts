import { afterEach, expect, it, vi } from "vitest";
import { reponseRetenue } from "../../tests/reponse-retenue";
import { croiser, oublierVeilles, Veille } from "../../tests/veille";
import type { Demande } from "../sync/recherche";
import { creerPassages } from "./passages";

const demande: Demande = {
  requete: "visite",
  perimetre: "reception",
  tri: false,
};

afterEach(() => {
  oublierVeilles();
  vi.unstubAllGlobals();
});

it("retient la dernière visibilité annoncée pour une ligne", () => {
  let prevenir!: IntersectionObserverCallback;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe = vi.fn();
      disconnect = vi.fn();
      constructor(callback: IntersectionObserverCallback) {
        prevenir = callback;
      }
    },
  );
  const fetch = vi.fn(async () => Response.json(null));
  vi.stubGlobal("fetch", fetch);
  creerPassages(demande, 3)(document.createElement("button"), "1", vi.fn());
  const observer = {} as IntersectionObserver;
  const entree = (isIntersecting: boolean) =>
    ({ isIntersecting }) as IntersectionObserverEntry;
  prevenir([], observer);
  prevenir([entree(true), entree(false)], observer);
  expect(fetch).not.toHaveBeenCalled();
  prevenir([entree(false), entree(true)], observer);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("charge au plus deux passages à la fois et saute les lignes sorties de l’écran ou retirées", async () => {
  vi.stubGlobal("IntersectionObserver", Veille);
  const retenue = reponseRetenue();
  const tropGros = reponseRetenue();
  const fetch = vi
    .fn()
    .mockReturnValueOnce(retenue.promise)
    .mockReturnValueOnce(tropGros.promise)
    .mockResolvedValueOnce(Response.json("visite du parc"))
    .mockResolvedValueOnce(Response.json("visite guidée"))
    .mockResolvedValueOnce(Response.json("visite du musée"));
  vi.stubGlobal("fetch", fetch);
  const observer = creerPassages(demande, 3);
  const zone = document.createElement("section");
  const lignes = Array.from({ length: 6 }, () =>
    zone.appendChild(document.createElement("button")),
  );
  const afficher = vi.fn();
  const arrets = lignes.map((ligne, i) => observer(ligne, String(i), afficher));
  croiser(zone, true);
  croiser(zone, true);
  expect(fetch).toHaveBeenCalledTimes(2);
  croiser(lignes[2], false);
  arrets[3]?.();
  arrets[0]?.();
  retenue.resolve(Response.json("réponse tardive"));
  await vi.waitFor(() => expect(afficher).toHaveBeenCalledTimes(2));
  expect(afficher.mock.calls).toEqual([["visite du parc"], ["visite guidée"]]);
  expect(fetch.mock.calls.map(([url]) => url.split("/")[4])).toEqual([
    "0",
    "1",
    "4",
    "5",
  ]);
  tropGros.resolve(new Response("", { status: 413 }));
  croiser(lignes[2], true);
  await vi.waitFor(() => expect(afficher).toHaveBeenCalledTimes(3));
  expect(afficher).toHaveBeenLastCalledWith("visite du musée");
  expect(fetch).toHaveBeenCalledTimes(5);
});

it("conserve l’extrait initial si la messagerie échoue ou ne donne aucun passage", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json(null))
    .mockResolvedValueOnce(Response.json("  "))
    .mockResolvedValueOnce(Response.json({ texte: "visite" }))
    .mockResolvedValueOnce(new Response("", { status: 413 }))
    .mockRejectedValueOnce(new Error("Indisponible"))
    .mockResolvedValueOnce(Response.json("visite possible"));
  vi.stubGlobal("fetch", fetch);
  const lire = creerPassages(demande, 3);
  const afficher = vi.fn();
  for (let i = 0; i < 6; i++)
    lire(document.createElement("div"), String(i), afficher);
  await vi.waitFor(() =>
    expect(afficher).toHaveBeenCalledWith("visite possible"),
  );
  expect(afficher).toHaveBeenCalledTimes(1);
});

it("réserve les préchargements aux recherches dans le texte et aux réseaux adaptés", async () => {
  const fetch = vi.fn(async () => Response.json("visite"));
  vi.stubGlobal("fetch", fetch);
  const ligne = document.createElement("button");
  const afficher = vi.fn();
  function chercher(filtres: Demande["filtres"]) {
    creerPassages({ ...demande, requete: "", filtres }, 3)(
      ligne,
      "1",
      afficher,
    );
  }
  chercher({ objet: "visite", sans: "parc" });
  expect(fetch).not.toHaveBeenCalled();
  chercher({ texte: "visite" });
  chercher({ expression: "visite" });
  chercher({ aussi: "visite" });
  vi.stubGlobal("navigator", { connection: { saveData: true } });
  chercher({ texte: "visite" });
  await vi.waitFor(() => expect(afficher).toHaveBeenCalledTimes(3));
  expect(fetch).toHaveBeenCalledTimes(3);
});
