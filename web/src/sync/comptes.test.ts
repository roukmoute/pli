import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Session } from "./session";
import type { Repere } from "./vues";

const fin = Math.ceil(Date.now() / 1000) + 120;
const session = (id: number, revision = 0, user = 1): Session => ({
  account_id: id,
  address: `boite${id}@recette.test`,
  expires_at: fin,
  contexte: `${user}.${id}.${revision}.${fin}`,
});
beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  sessionStorage.clear();
  localStorage.clear();
  history.replaceState(null, "", "/reception");
});
afterEach(() => vi.unstubAllGlobals());

it("préserve les copies et saisies de deux boîtes, puis retire seulement celle choisie", async () => {
  const {
    choisirAppareil,
    basculerAppareil,
    confirmerAppareil,
    oublierBoite,
    effacerAppareil,
  } = await import("./cache");
  const alice = await choisirAppareil(session(1), true);
  expect(await alice?.ecrire("corps", "même UID", "Alice")).toBe(true);
  await alice?.ecrire("brouillon", "même id", "texte A");
  const bob = await basculerAppareil(session(2));
  expect(bob?.prendre("corps", "même UID")).toBeUndefined();
  expect(alice?.prendre("corps", "même UID")).toBeUndefined();
  await bob?.ecrire("corps", "même UID", "Bob");
  await bob?.ecrire("brouillon", "même id", "texte B");
  const retour = await confirmerAppareil(session(1));
  expect(retour?.prendre("corps", "même UID")?.valeur).toBe("Alice");
  expect(retour?.prendre("brouillon", "même id")?.valeur).toBe("texte A");
  expect(bob?.prendre("corps", "même UID")).toBeUndefined();
  expect(await basculerAppareil(session(3, 0, 4))).toBeUndefined();
  const bobRevu = await basculerAppareil(session(2, 1));
  expect(bobRevu?.prendre("corps", "même UID")).toBeUndefined();
  expect(bobRevu?.prendre("brouillon", "même id")?.valeur).toBe("texte B");
  await oublierBoite(2);
  expect(bobRevu?.autorise()).toBe(false);
  expect(
    (await confirmerAppareil(session(1)))?.prendre("corps", "même UID")?.valeur,
  ).toBe("Alice");
  expect((await basculerAppareil(session(2)))?.toutes("brouillon")).toEqual([]);
  await oublierBoite(1);
  await effacerAppareil();
  expect((await choisirAppareil(session(1), true))?.toutes("corps")).toEqual(
    [],
  );
});

it("lie les requêtes JSON, fichiers et lectures de session à la boîte de l’onglet", async () => {
  const { confirmerBoite, lienCompte, boiteDemandee } = await import(
    "./onglet"
  );
  const { request, envoyerOctets, sessionDuCompte } = await import("./api");
  const serveur = vi.fn(async (_url: unknown, _init?: RequestInit) =>
    Response.json({}),
  );
  vi.stubGlobal("fetch", serveur);
  confirmerBoite(7);
  await request("/drafts", "POST", { objet: "exemple" });
  await envoyerOctets("/fichier", new Blob(["test"]), { "X-Offset": "0" });
  await sessionDuCompte(9);
  await request("/session", "POST");
  await request("/accounts", "POST");
  expect(
    serveur.mock.calls.map(([, options]) =>
      new Headers(options?.headers).get("X-Pli-Compte"),
    ),
  ).toEqual(["7", "7", "9", null, null]);
  expect(lienCompte("/original")).toBe("/original?compte=7");
  expect(lienCompte("/message", "boite")).toBe("/message?boite=7");
  expect(boiteDemandee()).toBe(7);
  history.replaceState(null, "", "/reception?boite=2");
  expect(boiteDemandee()).toBe(2);
  confirmerBoite();
  expect(lienCompte("/original")).toBe("/original");
});

it("mémorise page, section et point de lecture au changement et purge les traces de la seule boîte retirée", async () => {
  const {
    memoriserPage,
    marquerRepere,
    repereOnglet,
    pagePrecedente,
    effacerPosition,
  } = await import("./onglet");
  const ancre: Repere = {
    defilement: 160,
    section: "deja_vus",
    ancre: { fil: "premier", decalage: 16 },
    ordre: "date",
    filtre: "tous",
  };
  marquerRepere(2, "reception", ancre);
  history.replaceState({ retour: "/flux" }, "", "/fil/deux");
  memoriserPage(2);
  expect(pagePrecedente(2)).toEqual({ chemin: "/fil/deux", retour: "/flux" });
  expect(repereOnglet(2, "reception")).toEqual(ancre);
  expect(pagePrecedente(3)).toEqual({ chemin: "/reception" });
  sessionStorage.setItem("pli.envoi.2.x", "reçu 2");
  sessionStorage.setItem("pli.envoi.20.x", "reçu 20");
  effacerPosition(2);
  expect(repereOnglet(2, "reception")).toBeUndefined();
  expect(sessionStorage.getItem("pli.envoi.2.x")).toBeNull();
  expect(sessionStorage.getItem("pli.envoi.20.x")).toBe("reçu 20");
  sessionStorage.setItem("pli.position.3", '{"chemin":"//ailleurs.invalid"}');
  expect(pagePrecedente(3).chemin).toBe("/reception");
});
