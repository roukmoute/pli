import { flush } from "solid-js";
import { expect, it, vi } from "vitest";
import { reponseRetenue } from "../../tests/reponse-retenue";
import { ApiError } from "./api";
import type { ecouterCompte } from "./evenements";
import { RETRAIT } from "./onglet";
import { creerReceptionCommune, type PageCommune } from "./reception-unifiee";

function page(
  suite: string | null,
  ensemble = [1, 2],
  revision = 42,
): PageCommune {
  return {
    boites: ensemble.map((id) => ({
      id,
      adresse: `boite${id}@recette.test`,
      etiquette: { nom: `Boîte ${id}`, couleur: 0 },
      revision: id === 1 ? 900 : revision,
      total: 0,
      en_attente: 0,
    })),
    nouveaux: [],
    deja_vus: [],
    total: 0,
    curseur_suivant: suite,
  };
}
const erreur = (code: number) =>
  new ApiError(code, "refus", "Lecture refusée.");
type Charger = (
  curseur: string | null,
  signal: AbortSignal,
) => Promise<PageCommune>;
function flux() {
  const fermer = vi.fn();
  const ecouter = vi.fn<typeof ecouterCompte>().mockReturnValue(fermer);
  return { ecouter, fermer };
}

it("demande la même Réception sur chaque tranche et renvoie le signal d’annulation", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json(page("page +2")))
    .mockResolvedValueOnce(Response.json(page(null)));
  vi.stubGlobal("fetch", fetch);
  const { ecouter } = flux();
  const modele = creerReceptionCommune(undefined, ecouter);
  const arreter = modele.demarrer();
  await vi.waitFor(() => expect(modele.pages().length).toBe(1));
  await modele.suivante();
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    "/api/v1/views/reception?unifiee=1",
    "/api/v1/views/reception?unifiee=1&curseur=page+%2B2",
  ]);
  const signal = fetch.mock.calls[0][1].signal;
  expect(signal.aborted).toBe(false);
  arreter();
  expect(signal.aborted).toBe(true);
});

it("compare chaque révision à sa boîte et relit toutes les pages visibles une seule fois par lot", async () => {
  const charger = vi
    .fn<Charger>()
    .mockImplementation(async (c) => page(c ? null : "apres"));
  const { ecouter, fermer } = flux();
  const r = creerReceptionCommune(charger, ecouter);
  expect(r.suivante()).toBeUndefined();
  await r.actualiser();
  await r.suivante();
  expect(r.pages().length).toBe(2);
  expect(r.suivante()).toBeUndefined();
  expect(ecouter.mock.calls.map((c) => c[0])).toEqual([1, 2]);
  const [alice, bob] = ecouter.mock.calls.map((c) => c[1]);
  alice(899);
  bob(42);
  expect(charger).toHaveBeenCalledTimes(2);
  const premiere = reponseRetenue<PageCommune>();
  charger.mockReturnValueOnce(premiere.promise);
  bob(43);
  flush();
  expect(r.occupe()).toBe(true);
  bob(45);
  const fin = r.actualiser();
  premiere.resolve(page("apres"));
  await fin;
  expect(charger.mock.calls.map((c) => c[0])).toEqual([
    null,
    "apres",
    null,
    "apres",
    null,
    "apres",
  ]);
  expect(ecouter).toHaveBeenCalledTimes(2);
  expect(r.occupe()).toBe(false);
  charger.mockResolvedValue(page(null, [1]));
  alice();
  await vi.waitFor(() => expect(r.pages()).toEqual([page(null, [1])]));
  expect(fermer).toHaveBeenCalledTimes(1);
});

it("efface les lignes retirées et écarte une ancienne réponse pendant un changement d’autorisation", async () => {
  const ancienne = reponseRetenue<PageCommune>();
  const charger = vi
    .fn<Charger>()
    .mockResolvedValueOnce(page("apres"))
    .mockReturnValueOnce(ancienne.promise)
    .mockResolvedValue(page(null, [1]));
  const { ecouter, fermer } = flux();
  const r = creerReceptionCommune(charger, ecouter);
  const fin = r.demarrer();
  await vi.waitFor(() => expect(r.pages().length).toBe(1));
  const suite = r.suivante();
  const annonce = (key: string, value: string | null) =>
    window.dispatchEvent(new StorageEvent("storage", { key, newValue: value }));
  annonce("sans-rapport", "2");
  annonce(RETRAIT, null);
  expect(r.pages().length).toBe(1);
  annonce(RETRAIT, "2");
  flush();
  expect(r.pages()).toEqual([]);
  ancienne.resolve(page(null));
  await suite;
  expect(r.pages()).toEqual([page(null, [1])]);
  expect(fermer).toHaveBeenCalledTimes(2);
  window.dispatchEvent(new Event("focus"));
  window.dispatchEvent(new Event("online"));
  await vi.waitFor(() => expect(charger).toHaveBeenCalledTimes(5));
  const retenue = reponseRetenue<PageCommune>();
  charger.mockReturnValueOnce(retenue.promise);
  const dernier = r.actualiser();
  fin();
  retenue.resolve(page(null, [1, 2]));
  await dernier;
  window.dispatchEvent(new Event("focus"));
  window.dispatchEvent(new Event("online"));
  annonce(RETRAIT, "1");
  expect(charger).toHaveBeenCalledTimes(6);
  expect(r.pages()).toEqual([page(null, [1])]);
});

it("reprend sur la première page si le périmètre du curseur change et propose de réessayer après une coupure", async () => {
  const charger = vi
    .fn<Charger>()
    .mockResolvedValueOnce(page("suivante"))
    .mockRejectedValueOnce(erreur(400))
    .mockResolvedValueOnce(page(null, [1]))
    .mockRejectedValueOnce(new Error("réseau"))
    .mockRejectedValueOnce(erreur(403))
    .mockRejectedValueOnce(erreur(401));
  const { ecouter } = flux();
  const r = creerReceptionCommune(charger, ecouter);
  await r.actualiser();
  await r.suivante();
  expect(charger.mock.calls.map((c) => c[0])).toEqual([null, "suivante", null]);
  expect(r.pages()).toEqual([page(null, [1])]);
  expect(r.echec()).toBe(false);
  await r.actualiser();
  expect(r.echec()).toBe(true);
  expect(r.pages()).toHaveLength(1);
  for (const _code of [403, 401]) {
    await r.actualiser();
    expect(r.pages()).toEqual([]);
    expect(r.echec()).toBe(true);
  }
  charger
    .mockRejectedValueOnce(erreur(400))
    .mockRejectedValueOnce(new Error("hors ligne"))
    .mockResolvedValueOnce(page(null));
  await r.actualiser();
  expect(r.echec()).toBe(true);
  await r.actualiser();
  expect(r.echec()).toBe(false);
});

it("vérifie la portée quand un flux tombe et relit après une erreur de l’ancienne portée", async () => {
  let refuser!: (cause: Error) => void;
  const obsolete = new Promise<PageCommune>((_resoudre, rejeter) => {
    refuser = rejeter;
  });
  const charger = vi
    .fn<Charger>()
    .mockResolvedValueOnce(page("suite"))
    .mockReturnValueOnce(obsolete)
    .mockResolvedValue(page(null, [2]));
  const { ecouter } = flux();
  const r = creerReceptionCommune(charger, ecouter);
  const fermer = r.demarrer();
  await vi.waitFor(() => expect(ecouter).toHaveBeenCalledTimes(2));
  const connexion = ecouter.mock.calls[1][2];
  connexion?.(false);
  expect(charger).toHaveBeenCalledTimes(1);
  connexion?.(true);
  expect(charger).toHaveBeenCalledTimes(2);
  window.dispatchEvent(
    new StorageEvent("storage", { key: RETRAIT, newValue: "1" }),
  );
  refuser(new Error("ancienne connexion"));
  await vi.waitFor(() => expect(r.pages()).toEqual([page(null, [2])]));
  expect(r.echec()).toBe(false);
  fermer();
});

it("lit la révision du premier instantané et efface immédiatement une boîte retirée pendant une longue relecture", async () => {
  const debut = page("2", [1, 2], 90),
    suite = page("3", [1, 2], 800),
    fin = page(null, [1, 2], 800);
  const charger = vi
    .fn<Charger>()
    .mockResolvedValueOnce(debut)
    .mockResolvedValueOnce(suite)
    .mockResolvedValueOnce(fin);
  const { ecouter } = flux();
  const r = creerReceptionCommune(charger, ecouter);
  await r.actualiser();
  await r.suivante();
  await r.suivante();
  expect(r.pages()).toEqual([debut, suite, fin]);
  const retenue = reponseRetenue<PageCommune>(),
    nouveau = page("2", [2], 91);
  charger.mockResolvedValueOnce(nouveau).mockReturnValueOnce(retenue.promise);
  ecouter.mock.calls[1][1](91);
  await vi.waitFor(() => expect(charger).toHaveBeenCalledTimes(5));
  expect(r.pages()).toEqual([nouveau]);
  retenue.resolve(page(null, [2], 91));
  await vi.waitFor(() => expect(r.pages().length).toBe(2));
  charger.mockRejectedValueOnce(erreur(503));
  await r.actualiser();
  expect(r.pages().length).toBe(2);
  expect(r.echec()).toBe(true);
});

it("ignore les autres clés et la notification vide même si leur valeur ressemble à un retrait", async () => {
  const charger = vi.fn<Charger>().mockResolvedValue(page(null));
  const { ecouter, fermer } = flux();
  const r = creerReceptionCommune(charger, ecouter);
  const fin = r.demarrer();
  await vi.waitFor(() => expect(r.pages().length).toBe(1));
  for (const [key, newValue] of [
    ["autre", "2"],
    [RETRAIT, null],
  ]) {
    window.dispatchEvent(new StorageEvent("storage", { key, newValue }));
    flush();
    expect(r.pages().length).toBe(1);
    expect(fermer).not.toHaveBeenCalled();
    expect(charger).toHaveBeenCalledTimes(1);
  }
  fin();
});

it("relit exactement les tranches déjà affichées lorsque la liste a encore une suite", async () => {
  const charger = vi
    .fn<Charger>()
    .mockImplementation(async (c) =>
      page(c === null ? "deux" : c === "deux" ? "trois" : null),
    );
  const { ecouter } = flux();
  const r = creerReceptionCommune(charger, ecouter);
  expect(r.occupe()).toBe(false);
  expect(r.position.haut).toBe(0);
  await r.actualiser();
  await r.suivante();
  await r.actualiser();
  expect(charger.mock.calls.map((c) => c[0])).toEqual([
    null,
    "deux",
    null,
    "deux",
  ]);
  expect(r.pages().length).toBe(2);
});

it("tolère la dernière annonce d’un flux retiré pendant que les nouvelles autorisations sont en vol", async () => {
  const retenue = reponseRetenue<PageCommune>();
  const charger = vi
    .fn<Charger>()
    .mockResolvedValueOnce(page(null))
    .mockReturnValueOnce(retenue.promise);
  const { ecouter } = flux();
  const r = creerReceptionCommune(charger, ecouter);
  const fermer = r.demarrer();
  await vi.waitFor(() => expect(ecouter).toHaveBeenCalledTimes(2));
  const ancien = ecouter.mock.calls[1][1];
  window.dispatchEvent(
    new StorageEvent("storage", { key: RETRAIT, newValue: "2" }),
  );
  flush();
  expect(r.pages()).toEqual([]);
  expect(() => ancien(43)).not.toThrow();
  retenue.resolve(page(null, [1]));
  await vi.waitFor(() => expect(r.pages()).toEqual([page(null, [1])]));
  fermer();
});
