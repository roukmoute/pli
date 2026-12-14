import { afterEach, expect, it, vi } from "vitest";
import {
  ADRESSE_RATTACHEMENT,
  abandonnerRattachement,
  adresseConnexion,
  detacherIdentite,
  lireFederation,
  noterConfiance,
  prendreIssue,
  reconnecterBoite,
  reprendreConfiance,
} from "./federation";

afterEach(() => {
  history.replaceState(null, "", "/");
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

it("lit l’issue d’un retour une seule fois et garde le reste de l’adresse", () => {
  history.replaceState(
    { etat: 1 },
    "",
    "/reglages?a=1&federation=rattachee&b=2",
  );
  expect(prendreIssue()).toBe("rattachee");
  expect(`${location.pathname}${location.search}`).toBe("/reglages?a=1&b=2");
  expect(history.state).toEqual({ etat: 1 });
  expect(prendreIssue()).toBeUndefined();
  history.replaceState(null, "", "/?federation=autre");
  expect(prendreIssue()).toBeUndefined();
  expect(`${location.pathname}${location.search}`).toBe("/");
  for (const issue of [
    "refusee",
    "inconnue",
    "annulee",
    "indisponible",
    "deja_liee",
    "a_rattacher",
  ]) {
    history.replaceState(null, "", `/?federation=${issue}`);
    expect(prendreIssue()).toBe(issue);
  }
});

it("garde le choix de l’appareil de confiance pour un seul retour", () => {
  expect(reprendreConfiance()).toBeUndefined();
  noterConfiance(true);
  expect(reprendreConfiance()).toBe(true);
  expect(reprendreConfiance()).toBeUndefined();
  noterConfiance(false);
  expect(reprendreConfiance()).toBe(false);
  expect(sessionStorage.length).toBe(0);
});

it("part chez le fournisseur par le service, avec ou sans confiance", () => {
  expect(adresseConnexion(false)).toBe("/api/v1/federation/debut");
  expect(adresseConnexion(true)).toBe("/api/v1/federation/debut?confiance=1");
  expect(ADRESSE_RATTACHEMENT).toBe("/api/v1/federation/debut?rattacher=1");
});

it("lit l’annonce, abandonne, détache et reconnecte par l’API", async () => {
  const appels: [string, string, unknown][] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init: RequestInit) => {
      appels.push([url, init.method ?? "GET", init.body]);
      return Promise.resolve(
        url === "/api/v1/federation"
          ? Response.json({ fournisseur: { libelle: "Dex" } })
          : new Response(null, { status: 204 }),
      );
    }),
  );
  expect(await lireFederation()).toEqual({ fournisseur: { libelle: "Dex" } });
  await abandonnerRattachement();
  await detacherIdentite();
  await reconnecterBoite(2, "nouveau-secret");
  expect(appels).toEqual([
    ["/api/v1/federation", "GET", undefined],
    ["/api/v1/federation/attente", "DELETE", undefined],
    ["/api/v1/federation/identite", "DELETE", undefined],
    [
      "/api/v1/accounts/2/secret",
      "PUT",
      JSON.stringify({ password: "nouveau-secret" }),
    ],
  ]);
});
