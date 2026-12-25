import { flush } from "solid-js";
import { expect, it, vi } from "vitest";
import { fil } from "../../tests/fils";
import { reponseRetenue } from "../../tests/reponse-retenue";
import { ApiError } from "./api";
import type { ecouterCompte } from "./evenements";
import type { Demande, Lot } from "./fenetre-unifiee";
import { RETRAIT } from "./onglet";
import {
  type BoiteReception,
  creerListeCommune,
  creerReceptionCommune,
  type PageCommune,
} from "./reception-unifiee";

const ligne = (date: number, compte = (date % 2) + 1, id = String(date)) => ({
  ...fil(id, date),
  compte,
});
const boite = (
  id: number,
  total: number,
  revision: number,
): BoiteReception => ({
  id,
  total,
  revision,
  adresse: `b${id}@recette.test`,
  etiquette: { nom: `B${id}`, couleur: 0 },
  en_attente: 0,
});
const boites = [boite(1, 47, 900), boite(2, 48, 42)];
const plage = (haut: number, taille: number) =>
  Array.from({ length: taille }, (_, i) => ligne(haut - i));
const premiere = (): PageCommune => ({
  taille: 30,
  boites,
  nouveaux: plage(95, 30),
  deja_vus: [],
  total: 95,
  curseur_suivant: "suite",
});
const lot = (extra: Partial<Lot> = {}): Lot => ({
  boites,
  remplaces: [],
  modifies: [],
  retires: {},
  suivants: [],
  ...extra,
});
const flux = () => vi.fn<typeof ecouterCompte>().mockReturnValue(vi.fn());
const diff = () => vi.fn<(d: Demande, s: AbortSignal) => Promise<Lot>>();
const erreur = (status: number) =>
  new ApiError(status, "indisponible", "Réception indisponible.");

it("charge 30 puis 60 puis 90 fils et transmet une seule modification pour les trois pages", async () => {
  const get = vi.fn().mockResolvedValue(premiere()),
    suivre = diff()
      .mockResolvedValueOnce(lot({ suivants: plage(65, 30) }))
      .mockResolvedValueOnce(lot({ suivants: plage(35, 30) }));
  const ecouter = flux(),
    r = creerReceptionCommune(get, ecouter, suivre);
  expect(r.suivante()).toBeUndefined();
  await r.actualiser();
  await r.suivante();
  await r.suivante();
  const avant = r.fenetre()?.fils ?? [];
  expect(avant).toHaveLength(90);
  const [alice, bob] = ecouter.mock.calls.map((c) => c[1]);
  alice(899);
  bob(42);
  expect(suivre).toHaveBeenCalledTimes(2);
  const lu = { ...ligne(63), non_lu: false };
  suivre.mockResolvedValue(
    lot({ boites: [boites[0], boite(2, 48, 43)], modifies: [lu] }),
  );
  bob(43);
  await vi.waitFor(() => expect(r.fenetre()?.fils).toContain(lu));
  expect(r.fenetre()?.fils[0]).toBe(avant[0]);
  expect(
    suivre.mock.calls.map(([d]) => [d.ajout, d.borne?.date, d.capacite]),
  ).toEqual([
    [30, 66, 60],
    [30, 36, 90],
    [0, 6, 90],
  ]);
  expect(suivre.mock.calls[2][0].revisions).toEqual({ 1: 900, 2: 42 });
  expect(get).toHaveBeenCalledTimes(1);
  bob(43);
  expect(suivre).toHaveBeenCalledTimes(3);
  expect(r.occupe()).toBe(false);
});

it("replace une arrivée et comble uniquement la place libérée par une suppression", async () => {
  const ecouter = flux(),
    suivre = diff(),
    r = creerReceptionCommune(async () => premiere(), ecouter, suivre);
  await r.actualiser();
  suivre.mockResolvedValueOnce(
    lot({ modifies: [ligne(96)], boites: [boite(1, 48, 901), boites[1]] }),
  );
  await r.actualiser();
  expect(r.fenetre()?.fils).toEqual(plage(96, 30));
  suivre
    .mockResolvedValueOnce(lot({ retires: { 2: ["81"] } }))
    .mockResolvedValueOnce(lot({ suivants: [ligne(66)] }));
  await r.actualiser();
  expect(suivre.mock.calls.at(-1)?.[0]).toMatchObject({
    borne: { date: 67 },
    ajout: 1,
  });
  expect(r.fenetre()?.fils).toEqual(plage(96, 31).filter((f) => f.date !== 81));
});

it("rattrape une annonce en vol et distingue les homonymes dans deux comptes à la même date", async () => {
  const a = ligne(12, 1, "x"),
    b = ligne(12, 2, "x"),
    z = ligne(12, 2, "z");
  const comptes = [boite(1, 1, 1), boite(2, 2, 9)];
  const page = {
    ...premiere(),
    total: 3,
    boites: comptes,
    nouveaux: [a, b],
    deja_vus: [z],
  };
  const attendre = reponseRetenue<Lot>(),
    suivre = diff()
      .mockReturnValueOnce(attendre.promise)
      .mockResolvedValueOnce(
        lot({ boites: [boite(1, 0, 3), comptes[1]], retires: { 1: ["x"] } }),
      );
  const ecouter = flux(),
    r = creerReceptionCommune(async () => page, ecouter, suivre);
  await r.actualiser();
  expect(r.fenetre()?.fils).toEqual([z, b, a]);
  const suite = r.actualiser();
  ecouter.mock.calls[0][1](3);
  attendre.resolve(lot({ boites: comptes }));
  await suite;
  expect(r.fenetre()?.fils).toEqual([z, b]);
  expect(r.reste()).toBe(false);
});

it("remplace seulement la boîte à rattraper et applique les nouvelles autorisations", async () => {
  const a = ligne(1, 1),
    b = ligne(2, 2);
  const page = {
    ...premiere(),
    boites: [boite(1, 1, 900), boite(2, 1, 42)],
    total: 2,
    nouveaux: [a, b],
  };
  const suivre = diff()
    .mockResolvedValueOnce(
      lot({
        boites: [boite(1, 1, 900), boite(2, 1, 99)],
        remplaces: [2],
        modifies: [ligne(4, 2)],
      }),
    )
    .mockResolvedValueOnce(lot({ boites: [boite(2, 1, 99)] }));
  const ecouter = flux(),
    r = creerReceptionCommune(async () => page, ecouter, suivre);
  await r.actualiser();
  await r.actualiser();
  expect(r.fenetre()?.fils).toEqual([ligne(4, 2), a]);
  await r.actualiser();
  expect(r.fenetre()?.fils).toEqual([ligne(4, 2)]);
  expect(ecouter.mock.results[0].value).toHaveBeenCalledOnce();
});

it("garde les lignes hors connexion et efface la fenêtre si la session est refusée", async () => {
  const get = vi.fn().mockResolvedValue(premiere()),
    suivre = diff()
      .mockRejectedValueOnce(Error("hors ligne"))
      .mockRejectedValueOnce(erreur(403))
      .mockRejectedValueOnce(erreur(401));
  const r = creerReceptionCommune(get, flux(), suivre);
  await r.actualiser();
  await r.actualiser();
  expect(r.echec()).toBe(true);
  expect(r.fenetre()?.fils.length).toBe(30);
  for (const _ of [403, 401]) {
    await r.actualiser();
    expect(r.fenetre()).toBeUndefined();
    await r.actualiser();
    expect(r.echec()).toBe(false);
  }
});

it("écarte une réponse en vol après retrait dans un autre onglet ou démontage", async () => {
  const retenue = reponseRetenue<Lot>(),
    get = vi.fn().mockResolvedValue(premiere()),
    suivre = diff().mockReturnValueOnce(retenue.promise);
  const r = creerReceptionCommune(get, flux(), suivre);
  const fermer = r.demarrer();
  await vi.waitFor(() => expect(r.fenetre()).toBeDefined());
  const enVol = r.suivante();
  const annoncer = (key: string, value: string | null) =>
    window.dispatchEvent(new StorageEvent("storage", { key, newValue: value }));
  annoncer("autre", "1");
  annoncer(RETRAIT, null);
  expect(r.fenetre()).toBeDefined();
  annoncer(RETRAIT, "1");
  flush();
  expect(r.fenetre()).toBeUndefined();
  get.mockResolvedValueOnce({ ...premiere(), boites: [boites[1]] });
  retenue.resolve(lot());
  await enVol;
  expect(r.fenetre()?.boites).toEqual([boites[1]]);
  const derniere = reponseRetenue<Lot>();
  suivre.mockReturnValueOnce(derniere.promise);
  const fin = r.actualiser();
  fermer();
  derniere.resolve(lot());
  await fin;
  window.dispatchEvent(new Event("focus"));
  window.dispatchEvent(new Event("online"));
  annoncer(RETRAIT, "2");
  expect(suivre).toHaveBeenCalledTimes(2);
});

it("envoie les révisions et la borne à l’API et partage le signal d’annulation", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json(premiere()))
    .mockResolvedValueOnce(Response.json(lot({ suivants: plage(65, 30) })));
  vi.stubGlobal("fetch", fetch);
  const r = creerReceptionCommune(undefined, flux());
  const fermer = r.demarrer();
  await vi.waitFor(() => expect(r.fenetre()).toBeDefined());
  await r.suivante();
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    "/api/v1/views/reception?unifiee=1",
    "/api/v1/views/reception/changements",
  ]);
  const init = fetch.mock.calls[1][1];
  expect(init.method).toBe("POST");
  expect(JSON.parse(init.body)).toEqual({
    revisions: { 1: 900, 2: 42 },
    borne: { date: 66, compte: 1, fil: "66" },
    capacite: 60,
    ajout: 30,
  });
  expect(init.signal).toBe(fetch.mock.calls[0][1].signal);
  expect(init.signal.aborted).toBe(false);
  fermer();
  expect(init.signal.aborted).toBe(true);
});

it("garde un seul clic sur la suite pendant un rattrapage et fusionne les arrivées de la même lecture", async () => {
  const attente = reponseRetenue<Lot>(),
    tranche = reponseRetenue<Lot>();
  const suivre = diff()
    .mockReturnValueOnce(attente.promise)
    .mockReturnValueOnce(tranche.promise);
  const r = creerReceptionCommune(async () => premiere(), flux(), suivre);
  await r.actualiser();
  const fin = r.actualiser();
  r.suivante();
  r.suivante();
  attente.resolve(lot());
  await vi.waitFor(() => expect(suivre).toHaveBeenCalledTimes(2));
  r.suivante();
  tranche.resolve(
    lot({
      modifies: [ligne(96)],
      suivants: plage(65, 30),
      boites: [boite(1, 48, 901), boites[1]],
    }),
  );
  await fin;
  expect(r.fenetre()?.fils).toEqual(plage(96, 60));
  expect(suivre.mock.calls.map(([d]) => d.ajout)).toEqual([0, 30]);
});

it("parcourt les identifiants Unicode dans l’ordre de SQLite et accueille le premier courrier d’une boîte vide", async () => {
  const ids = ["a", "aé", "\uE000", "😀"];
  const p = {
    ...premiere(),
    nouveaux: ids.map((id) => ligne(12, 1, id)),
    taille: 4,
    total: 4,
  };
  const r = creerReceptionCommune(async () => p, flux());
  await r.actualiser();
  expect(r.fenetre()?.fils.map((f) => f.id)).toEqual([
    "😀",
    "\uE000",
    "aé",
    "a",
  ]);
  const suivre = diff().mockResolvedValue(
    lot({ boites: [boite(2, 1, 43)], suivants: [ligne(99)] }),
  );
  const vide = creerReceptionCommune(
    async () => ({ ...premiere(), nouveaux: [], total: 0 }),
    flux(),
    suivre,
  );
  await vide.actualiser();
  await vide.actualiser();
  expect(suivre).toHaveBeenCalledTimes(1);
  expect(suivre.mock.calls[0][0]).toMatchObject({ borne: null, ajout: 30 });
  expect(vide.fenetre()?.fils).toEqual([ligne(99)]);
});

it("vérifie la portée à la coupure SSE et au retour dans l’onglet puis ignore les annonces de l’ancienne boîte", async () => {
  const enCours = reponseRetenue<Lot>(),
    initiale = reponseRetenue<PageCommune>();
  const charger = vi
    .fn()
    .mockResolvedValueOnce(premiere())
    .mockReturnValue(initiale.promise);
  const ecouter = flux(),
    suivre = diff()
      .mockReturnValueOnce(enCours.promise)
      .mockResolvedValue(lot());
  const r = creerReceptionCommune(charger, ecouter, suivre);
  const fermer = r.demarrer();
  await vi.waitFor(() => expect(ecouter).toHaveBeenCalledTimes(2));
  const [, annoncer, etat] = ecouter.mock.calls[1];
  etat?.(false);
  expect(suivre).not.toHaveBeenCalled();
  etat?.(true);
  flush();
  expect(r.occupe()).toBe(true);
  enCours.resolve(lot());
  await vi.waitFor(() => expect(r.occupe()).toBe(false));
  expect(r.position.haut).toBe(0);
  for (const evenement of ["focus", "online"]) {
    const avant = suivre.mock.calls.length;
    window.dispatchEvent(new Event(evenement));
    await vi.waitFor(() => expect(suivre).toHaveBeenCalledTimes(avant + 1));
  }
  window.dispatchEvent(
    new StorageEvent("storage", { key: RETRAIT, newValue: "2" }),
  );
  flush();
  annoncer(43);
  expect(r.fenetre()).toBeUndefined();
  fermer();
  initiale.resolve(premiere());
  await vi.waitFor(() => expect(r.occupe()).toBe(false));
  expect(r.fenetre()).toBeUndefined();
});

it("garde le courrier affiché sur une erreur serveur et ignore les notifications de stockage étrangères", async () => {
  const get = vi.fn().mockResolvedValue(premiere()),
    suivre = diff().mockRejectedValue(erreur(503));
  const r = creerReceptionCommune(get, flux(), suivre);
  expect(r.occupe()).toBe(false);
  const fermer = r.demarrer();
  await vi.waitFor(() => expect(r.fenetre()?.fils).toHaveLength(30));
  const f = r.fenetre();
  for (const [key, newValue] of [
    ["sans-rapport", "2"],
    [RETRAIT, null],
  ]) {
    window.dispatchEvent(new StorageEvent("storage", { key, newValue }));
    flush();
    expect(r.fenetre()).toBe(f);
    expect(suivre).not.toHaveBeenCalled();
    expect(get).toHaveBeenCalledTimes(1);
  }
  await r.actualiser();
  expect(r.echec()).toBe(true);
  expect(r.fenetre()).toBe(f);
  fermer();
});

it("lit et suit chaque vue réunie à sa propre adresse", async () => {
  const page = {
    taille: 30,
    boites: [],
    nouveaux: [],
    deja_vus: [],
    total: 0,
    curseur_suivant: null,
  };
  const fetch = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
    Response.json(page),
  );
  vi.stubGlobal("fetch", fetch);
  const flux = creerListeCommune("flux", () => () => {});
  const arreter = flux.demarrer();
  await flux.actualiser();
  await flux.actualiser();
  const [premiere, ...suivantes] = fetch.mock.calls.map(([url]) => String(url));
  expect(premiere).toBe("/api/v1/views/flux?unifiee=1");
  expect(suivantes.length).toBeGreaterThan(0);
  expect(new Set(suivantes)).toEqual(
    new Set(["/api/v1/views/flux/changements"]),
  );
  arreter();
});

it("fusionne les ouvertures de plusieurs boîtes et pagine depuis la dernière lecture visible", async () => {
  const a = { ...ligne(41, 2), non_lu: false, ouverture: 80_000_001 };
  const b = { ...ligne(40, 1), non_lu: false, ouverture: 80_000_002 };
  const comptes = [boite(1, 2, 1), boite(2, 1, 2)];
  const page = {
    ...premiere(),
    boites: comptes,
    nouveaux: [],
    deja_vus: [b, a],
    total: 3,
    taille: 2,
  };
  const suivre = diff()
    .mockResolvedValueOnce(
      lot({ boites: comptes, suivants: [{ ...ligne(39, 1), non_lu: false }] }),
    )
    .mockResolvedValueOnce(
      lot({ boites: comptes, modifies: [{ ...a, ouverture: 80_000_003 }] }),
    );
  const r = creerReceptionCommune(async () => page, flux(), suivre);
  const dates = () => r.fenetre()?.fils.map((f) => f.date);
  await r.actualiser();
  expect(dates()).toEqual([40, 41]);
  await r.suivante();
  expect(suivre.mock.calls[0][0].borne).toEqual({
    date: 41,
    compte: 2,
    fil: "41",
    ouverture: a.ouverture,
  });
  expect(dates()).toEqual([40, 41, 39]);
  await r.actualiser();
  expect(dates()).toEqual([41, 40, 39]);
});

it("suit la pile commune sans nouvelle page même si seules les cartes changent", async () => {
  const reponses = { total: 2, fils: [ligne(101), ligne(100)] };
  const get = vi.fn(async () => ({ ...premiere(), reponses }));
  const suivre = diff()
    .mockResolvedValueOnce(lot({ reponses: { total: 1, fils: [ligne(100)] } }))
    .mockResolvedValueOnce(lot());
  const r = creerReceptionCommune(get, flux(), suivre);
  await r.actualiser();
  expect(r.fenetre()?.reponses).toEqual(reponses);
  const lignes = r.fenetre()?.fils;
  await r.actualiser();
  expect(r.fenetre()?.reponses?.fils).toEqual([ligne(100)]);
  await r.actualiser();
  expect(r.fenetre()?.reponses).toBeUndefined();
  expect(r.fenetre()?.fils).toBe(lignes);
  expect(get).toHaveBeenCalledOnce();
});
