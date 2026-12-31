import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fil, page } from "../../tests/fils";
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
  sessionStorage.setItem("pli.relances", "[100000]");
  effacerPosition(2);
  expect(sessionStorage.getItem("pli.relances")).toBe("[100000]");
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
  expect(sessionStorage.getItem("pli.relances")).toBeNull();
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
  const a = await choisirAppareil(session(1, 0, 7), true);
  await a?.ecrire("brouillon", "id", "texte A");
  await a?.ecrire("operation", "ancien-geste", "A");
  const b = await basculerAppareil(session(2, 0, 7));
  await b?.ecrire("brouillon", "id", "texte B");
  await b?.ecrire("operation", "ancien-geste", "B");
  await verrouillerAppareil();
  const verrou = JSON.parse(localStorage.getItem(APPAREIL) as string);
  expect([verrou.address, verrou.liees[1].address]).toEqual(["", ""]);
  expect([a?.autorise(), b?.autorise()]).toEqual([false, false]);
  expect(await basculerAppareil(session(1, 0, 7))).toBeUndefined();
  const reprise = await choisirAppareil(session(1, 0, 7), true);
  expect(reprise?.toutes("operation")).toEqual([]);
  expect(reprise?.prendre("brouillon", "id")?.valeur).toBe("texte A");
  vi.stubGlobal("performance", {
    getEntriesByType: () => [
      {
        serverTiming: [{ name: "pli", description: session(1, 0, 7).contexte }],
      },
    ],
  });
  expect(await reprendreAppareil(2)).toBeUndefined();
  expect((await reprendreAppareil(1))?.session.account_id).toBe(1);
  const retour = await basculerAppareil(session(2, 0, 7));
  expect(retour?.toutes("operation")).toEqual([]);
  expect(retour?.prendre("brouillon", "id")?.valeur).toBe("texte B");
});

it("limite la vérification à la connexion et transmet son annulation", async () => {
  const { verifierBoite } = await import("./session");
  const signal = new AbortController().signal;
  const adresse = "bob@recette.test";
  const serveur = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ adresse }));
  vi.stubGlobal("fetch", serveur);
  expect(await verifierBoite(adresse, "exemple", signal)).toEqual({ adresse });
  expect(serveur).toHaveBeenCalledWith(
    "/api/v1/accounts/verification",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ address: adresse, password: "exemple" }),
      signal,
    }),
  );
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
    history.replaceState(null, "", "/fil/lien-direct?boite=2");
    restaurerRetour(2);
    expect(location.pathname).toBe("/fil/lien-direct");
    expect(ajouter).not.toHaveBeenCalled();
    history.replaceState(null, "", "/fil/a?boite=2");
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

it("enregistre le nombre de fils déjà chargés dans les deux sections et préfère le repère de l’onglet", async () => {
  const { choisirAppareil } = await import("./cache");
  const { creerCourrier } = await import("./vues");
  const { memoriserPage, repereOnglet } = await import("./onglet");
  const disque = await choisirAppareil(session(2), true);
  expect(disque).toBeDefined();
  const entree = creerCourrier(2, false, disque).obtenirVue("reception");
  memoriserPage(2);
  await entree.sauverRepere();
  expect(repereOnglet(2, "reception")?.lignes_chargees).toBeUndefined();
  const valeur = {
    ...page([fil("a", 4), fil("b", 3)], null, 2),
    compte: 2,
    deja_vus: [fil("c", 1, false)],
  };
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(valeur)));
  await entree.charger();
  entree.repere.defilement = 168;
  await entree.sauverRepere();
  expect(repereOnglet(2, "reception")).toMatchObject({
    lignes_chargees: 3,
    defilement: 168,
  });
  await disque?.ecrire("repere", "reception", {
    ...entree.repere,
    defilement: 24,
  });
  expect(
    creerCourrier(2, false, disque).obtenirVue("reception").repere.defilement,
  ).toBe(168);
});

it("respecte le consentement d’un autre onglet et les appareils enregistrés avant le multi-comptes", async () => {
  const {
    APPAREIL,
    choisirAppareil,
    basculerAppareil,
    effacerAppareil,
    oublierBoite,
    reprendreAppareil,
  } = await import("./cache");
  expect(await basculerAppareil(session(2))).toBeUndefined();
  const ancienne = await choisirAppareil(session(1), true);
  await ancienne?.ecrire("corps", "fil", "privé");
  const etat = JSON.parse(localStorage.getItem(APPAREIL) as string);
  delete etat.liees;
  localStorage.setItem(APPAREIL, JSON.stringify(etat));
  await oublierBoite(2);
  vi.stubGlobal("performance", {
    getEntriesByType: () => [
      { serverTiming: [{ name: "pli", description: session(2).contexte }] },
    ],
  });
  expect(await reprendreAppareil(2)).toBeUndefined();
  expect(ancienne?.autorise()).toBe(true);
  localStorage.setItem(
    APPAREIL,
    JSON.stringify({ ...etat, contexte: session(1, 1).contexte }),
  );
  expect(ancienne?.autorise()).toBe(false);
  await effacerAppareil();
  localStorage.setItem(APPAREIL, JSON.stringify(etat));
  expect(ancienne?.autorise()).toBe(false);
  expect(ancienne?.prendre("corps", "fil")).toBeUndefined();
});

it("ouvre directement la réception voulue même après la lecture d’un fil dans la boîte choisie", async () => {
  const { allerDansBoite, ouvrirDansBoite } = await import("./onglet");
  sessionStorage.setItem(
    "pli.position.2",
    JSON.stringify({ chemin: "/fil/sauve" }),
  );
  const replace = vi.fn(),
    assign = vi.fn();
  vi.stubGlobal("location", { replace, assign });
  try {
    allerDansBoite(2, "toutes");
    allerDansBoite(2, "filtre");
    allerDansBoite(2);
    ouvrirDansBoite(2, "/ecrire");
    expect(replace.mock.calls.map(([u]) => u)).toEqual([
      "/reception?boite=2",
      "/reception/boite?boite=2",
      "/fil/sauve?boite=2",
    ]);
    expect(assign).toHaveBeenCalledWith("/ecrire?boite=2");
    ouvrirDansBoite(2, "/repondre-plus-tard?liste");
    expect(assign).toHaveBeenCalledWith("/repondre-plus-tard?liste&boite=2");
  } finally {
    vi.unstubAllGlobals();
  }
});
