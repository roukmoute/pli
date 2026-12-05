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

it("respecte une boîte explicite, y compris une valeur périmée, vide ou invalide", async () => {
  const {
    boiteDemandee,
    confirmerBoite,
    memoriserPage,
    pagePrecedente,
    repereOnglet,
  } = await import("./onglet");
  confirmerBoite(7);
  for (const [valeur, attendu] of [
    ["1", 1],
    ["0", undefined],
    ["", undefined],
    ["1.5", undefined],
    ["non", undefined],
    ["9007199254740992", undefined],
  ] as const) {
    history.replaceState(null, "", `/brouillons?boite=${valeur}`);
    expect(boiteDemandee()).toBe(attendu);
  }
  memoriserPage(7);
  expect(pagePrecedente(7)).toEqual({ chemin: "/brouillons" });
  sessionStorage.setItem("pli.position.7", "{}");
  expect(pagePrecedente(7)).toEqual({ chemin: "/reception" });
  for (const valeur of ["", "false", "illisible", '{"defilement":"trois"}']) {
    sessionStorage.setItem("pli.position.7.reception", valeur);
    expect(repereOnglet(7, "reception")).toBeUndefined();
  }
});

it("retire aussi les repères en mémoire et les saisies de l’onglet en préservant les autres clés", async () => {
  const { effacerPosition, marquerRepere, memoriserPage, repereOnglet } =
    await import("./onglet");
  const repere: Repere = {
    defilement: 10,
    section: "nouveaux",
    ordre: "date",
    filtre: "tous",
  };
  for (const id of [2, 20]) {
    marquerRepere(id, "reception", repere);
    sessionStorage.setItem(
      `pli.redaction.operations.80.${id}.app.id`,
      "réponse",
    );
  }
  sessionStorage.setItem("autre.cle.de.test.2", "garder");
  effacerPosition(2);
  memoriserPage(2);
  memoriserPage(20);
  expect(repereOnglet(2, "reception")).toBeUndefined();
  expect(repereOnglet(20, "reception")).toEqual(repere);
  expect(
    sessionStorage.getItem("pli.redaction.operations.80.2.app.id"),
  ).toBeNull();
  expect(sessionStorage.getItem("pli.redaction.operations.80.20.app.id")).toBe(
    "réponse",
  );
  effacerPosition();
  memoriserPage(20);
  expect(repereOnglet(20, "reception")).toBeUndefined();
  expect(
    sessionStorage.getItem("pli.redaction.operations.80.20.app.id"),
  ).toBeNull();
  expect(sessionStorage.getItem("autre.cle.de.test.2")).toBe("garder");
});

it("retrouve les deux brouillons après expiration même en se reconnectant par l’autre adresse", async () => {
  const {
    APPAREIL,
    choisirAppareil,
    basculerAppareil,
    verrouillerAppareil,
    reprendreAppareil,
  } = await import("./cache");
  const a = await choisirAppareil(session(1), true);
  await a?.ecrire("brouillon", "id", "texte A");
  const b = await basculerAppareil(session(2));
  await b?.ecrire("brouillon", "id", "texte B");
  await verrouillerAppareil();
  const verrou = JSON.parse(localStorage.getItem(APPAREIL) as string);
  expect([verrou.address, verrou.liees[1].address]).toEqual(["", ""]);
  expect([a?.autorise(), b?.autorise()]).toEqual([false, false]);
  const reprise = await choisirAppareil(session(1), true);
  expect(reprise?.prendre("brouillon", "id")?.valeur).toBe("texte A");
  vi.stubGlobal("performance", {
    getEntriesByType: () => [
      { serverTiming: [{ name: "pli", description: session(1).contexte }] },
    ],
  });
  expect(await reprendreAppareil(2)).toBeUndefined();
  expect((await reprendreAppareil(1))?.session.account_id).toBe(1);
  const retour = await basculerAppareil(session(2));
  expect(retour?.prendre("brouillon", "id")?.valeur).toBe("texte B");
});

it("renvoie les boîtes accessibles et la session suivante, puis ferme la dernière", async () => {
  const { ajouterBoite, choisirBoite, lireComptes, retirerBoite } =
    await import("./session");
  const identite = session(2);
  const retour = () =>
    Response.json(identite, {
      headers: { "X-Pli-Cache": identite.contexte as string },
    });
  const catalogue = {
    boites: [{ id: 2, adresse: identite.address }],
    gestion: true,
  };
  const serveur = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(catalogue))
    .mockResolvedValueOnce(retour())
    .mockResolvedValueOnce(retour())
    .mockResolvedValueOnce(retour())
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", serveur);
  expect(await lireComptes()).toEqual(catalogue);
  expect(await ajouterBoite(identite.address, "exemple")).toEqual(identite);
  expect(await choisirBoite(2)).toEqual(identite);
  expect(await retirerBoite(1)).toEqual(identite);
  expect(await retirerBoite(2)).toBeUndefined();
  expect(
    serveur.mock.calls.map(([chemin, init]) => [chemin, init?.method]),
  ).toEqual([
    ["/api/v1/accounts", "GET"],
    ["/api/v1/accounts", "POST"],
    ["/api/v1/accounts/2/active", "PUT"],
    ["/api/v1/accounts/1", "DELETE"],
    ["/api/v1/accounts/2", "DELETE"],
  ]);
});

it("restaure le retour du fil dans sa boîte une fois, même après plusieurs confirmations", async () => {
  const { memoriserPage, restaurerRetour, pagePrecedente } = await import(
    "./onglet"
  );
  history.replaceState({ retour: "/dossier/4" }, "", "/fil/a");
  memoriserPage(2);
  history.replaceState(null, "", "/fil/a?boite=2");
  const ajouter = vi.spyOn(history, "pushState");
  try {
    restaurerRetour(8);
    expect(ajouter).not.toHaveBeenCalled();
    restaurerRetour(2);
    expect(history.state.retour).toBe("/dossier/4");
    restaurerRetour(2);
    expect(ajouter).toHaveBeenCalledTimes(1);
    const precedent = new Promise<Event>((r) =>
      window.addEventListener("popstate", r, { once: true }),
    );
    history.back();
    await precedent;
    expect(location.pathname + location.search).toBe("/dossier/4?boite=2");
    history.replaceState({ retour: "//autre.invalid/" }, "", "/fil/a");
    memoriserPage(2);
    expect(pagePrecedente(2)).toEqual({ chemin: "/fil/a" });
  } finally {
    ajouter.mockRestore();
  }
});
