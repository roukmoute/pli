import { flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { fixe, libre, preferencesDeTest } from "../../tests/preferences";
import {
  choisirLangue,
  langue,
  langueDeLAppareil,
  memoriserLangue,
} from "../i18n";
import { affichage, choisirAffichage } from "../i18n/dates";
import {
  apparenceDe,
  appliquerPreferences,
  choisirComportement,
  choixDe,
  comportement,
  creerPreferences,
  ecrireAppareil,
  effacerApparence,
  lireAppareil,
  oublierAppareil,
  preferences,
  retenue,
  sontPreferences,
} from "./preferences";

afterEach(() => {
  localStorage.clear();
  effacerApparence();
  choisirLangue("fr");
  choisirAffichage({ format: "24h" });
  choisirComportement({ luALOuverture: true });
  flush();
});

it("ne reconnaît que des préférences qui portent chaque réglage avec sa valeur", () => {
  const completes = preferencesDeTest();
  expect(sontPreferences(completes)).toBe(true);
  expect(sontPreferences(null)).toBe(false);
  expect(sontPreferences("préférences")).toBe(false);
  expect(sontPreferences({})).toBe(false);
  const { densite: _, ...sansDensite } = completes;
  expect(sontPreferences(sansDensite)).toBe(false);
  expect(sontPreferences({ ...completes, langue: null })).toBe(false);
  expect(sontPreferences({ ...completes, langue: "fr" })).toBe(false);
  expect(sontPreferences({ ...completes, fuseau: { herite: true } })).toBe(
    false,
  );
});

it("refuse une réponse incomplète du serveur, à la lecture comme à l’enregistrement", async () => {
  const reponses = [
    Response.json({}),
    Response.json({ langue: { valeur: "fr" } }),
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => reponses.shift()),
  );
  await expect(preferences.lire()).rejects.toThrow("Préférences illisibles.");
  await expect(
    preferences.regler({
      langue: null,
      fuseau: null,
      format_horaire: null,
      lignes_par_page: null,
      lu_a_l_ouverture: null,
      lecture_en_serie: null,
    }),
  ).rejects.toThrow("Préférences illisibles.");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json(preferencesDeTest())),
  );
  expect(await preferences.lire()).toEqual(preferencesDeTest());
  vi.unstubAllGlobals();
});

it("ne garde comme choix du compte que les valeurs qui ne sont pas héritées", () => {
  expect(choixDe(preferencesDeTest())).toEqual({
    langue: null,
    fuseau: null,
    format_horaire: null,
    lignes_par_page: null,
    lu_a_l_ouverture: null,
    lecture_en_serie: null,
  });
  expect(
    choixDe(
      preferencesDeTest({
        langue: libre("en", false),
        fuseau: libre<string | null>("Europe/Paris", false),
        lignes_par_page: libre(12, false),
        lecture_en_serie: libre(true, false),
      }),
    ),
  ).toEqual({
    langue: "en",
    fuseau: "Europe/Paris",
    format_horaire: null,
    lignes_par_page: 12,
    lu_a_l_ouverture: null,
    lecture_en_serie: true,
  });
});

it("garde les réglages de l’appareil, et ignore un stockage illisible", () => {
  expect(lireAppareil()).toEqual({});
  ecrireAppareil({ theme: "sombre", densite: "compacte" });
  expect(lireAppareil()).toEqual({ theme: "sombre", densite: "compacte" });
  localStorage.setItem("pli.preferences.appareil", "{pas du json");
  expect(lireAppareil()).toEqual({});
  localStorage.setItem("pli.preferences.appareil", "3");
  expect(lireAppareil()).toEqual({});
  localStorage.setItem("pli.preferences.appareil", "null");
  expect(lireAppareil()).toEqual({});
});

it("oublie l’apparence et la langue d’un appareil partagé, et rien d’autre", () => {
  ecrireAppareil({ densite: "compacte", largeur_lecture: "large" });
  memoriserLangue("en");
  choisirLangue("en");
  localStorage.setItem("pli.autre", "gardé");
  oublierAppareil();
  expect(lireAppareil()).toEqual({});
  expect(localStorage.getItem("pli.preferences.appareil")).toBeNull();
  expect(localStorage.getItem("pli.langue")).toBeNull();
  expect(langueDeLAppareil()).toBe("fr");
  expect(langue()).toBe("fr");
  expect(document.documentElement.lang).toBe("fr");
  expect(localStorage.getItem("pli.autre")).toBe("gardé");
});

it("retient le choix de l’appareil tant que l’instance le laisse libre", () => {
  expect(retenue(libre("clair"), "sombre")).toBe("sombre");
  expect(retenue(libre("clair"), undefined)).toBe("clair");
  expect(retenue(fixe("clair"), "sombre")).toBe("clair");
  expect(
    apparenceDe(preferencesDeTest({ densite: fixe("compacte") }), {
      theme: "systeme",
      largeur_lecture: "large",
      densite: "confortable",
    }),
  ).toEqual({
    theme: "systeme",
    largeur_lecture: "large",
    densite: "compacte",
  });
});

it("garde la langue de l’appareil pour la page de connexion", () => {
  expect(langueDeLAppareil()).toBe("fr");
  memoriserLangue("en");
  expect(langueDeLAppareil()).toBe("en");
  localStorage.setItem("pli.langue", "de");
  expect(langueDeLAppareil()).toBe("fr");
});

it("parle français sur un appareil sans stockage local", () => {
  vi.stubGlobal("localStorage", undefined);
  try {
    expect(langueDeLAppareil()).toBe("fr");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("applique la langue, les dates, le comportement et l’apparence, puis les efface", () => {
  ecrireAppareil({ largeur_lecture: "large" });
  appliquerPreferences(
    preferencesDeTest({
      langue: libre("en", false),
      fuseau: libre<string | null>("Asia/Tokyo", false),
      format_horaire: libre("12h", false),
      lu_a_l_ouverture: libre(false, false),
      theme: fixe("sombre"),
      densite: fixe("compacte"),
    }),
  );
  flush();
  expect(langue()).toBe("en");
  expect(langueDeLAppareil()).toBe("en");
  expect(affichage()).toEqual({ fuseau: "Asia/Tokyo", format: "12h" });
  expect(comportement()).toEqual({ luALOuverture: false });
  const racine = document.documentElement;
  expect({ ...racine.dataset }).toEqual({
    theme: "sombre",
    lecture: "large",
    densite: "compacte",
  });
  // Sans fuseau choisi, les dates suivent celui de l’appareil.
  appliquerPreferences(preferencesDeTest());
  flush();
  expect(affichage()).toEqual({ fuseau: undefined, format: "24h" });
  effacerApparence();
  expect({ ...racine.dataset }).toEqual({});
});

it("lit les préférences une fois, puis prend celles que le serveur vient d’enregistrer", async () => {
  const lues = preferencesDeTest();
  const acces = {
    lire: vi.fn(async () => lues),
    regler: vi.fn(),
  };
  const source = creerPreferences(acces);
  expect(source.valeur()).toBeUndefined();
  await source.charger();
  expect(source.valeur()).toBe(lues);
  expect(acces.lire).toHaveBeenCalledTimes(1);
  const nouvelles = preferencesDeTest({ lignes_par_page: libre(7, false) });
  source.remplacer(nouvelles);
  expect(source.valeur()).toBe(nouvelles);
  expect(source.acces).toBe(acces);
});
