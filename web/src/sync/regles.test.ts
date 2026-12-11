import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import { type EtatRegles, type Regle, regles } from "./regles";

const factures: Regle = {
  name: "Factures",
  is_enabled: true,
  has_all_of: true,
  conditions: [{ property: "from", operator: "contains", value: "factures@" }],
  actions: [{ type: "move", value: "Factures" }],
};
const etat: EtatRegles = { hebergement: 4242, regles: [factures], relu_a: 1 };

function repondre(statut: number, corps: unknown) {
  const appels: { url: string; init?: RequestInit }[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    appels.push({ url, init });
    return Response.json(corps, { status: statut });
  });
  return appels;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("regles", () => {
  it("rend l’état relu d’une opération accordée", async () => {
    const appels = repondre(200, etat);
    expect(await regles.lire()).toEqual({ etat, refus: null });
    expect(appels[0]?.url).toBe("/api/v1/rules");
    expect(appels[0]?.init?.method).toBe("GET");
    expect(appels[0]?.init?.body).toBeUndefined();
  });

  it("rend l’état relu et l’explication d’un refus de l’hébergeur", async () => {
    repondre(403, {
      code: "droit_manquant",
      message: "Droit manquant.",
      ...etat,
    });
    expect(await regles.activer("Factures", false)).toEqual({
      etat: { ...etat },
      refus: { code: "droit_manquant", message: "Droit manquant." },
    });
  });

  it("laisse passer une erreur qui ne porte pas d’état", async () => {
    repondre(422, { code: "requete_invalide", message: "Requête invalide." });
    const erreur = await regles.lire().catch((e: unknown) => e);
    expect(erreur).toBeInstanceOf(ApiError);
    expect((erreur as ApiError).code).toBe("requete_invalide");
    repondre(502, { code: "x", message: "y", regles: "aucune" });
    await expect(regles.lire()).rejects.toBeInstanceOf(ApiError);
    repondre(500, null);
    await expect(regles.lire()).rejects.toBeInstanceOf(ApiError);
  });

  it("adresse chaque opération à sa route, avec son corps", async () => {
    const appels = repondre(200, etat);
    await regles.confier("jeton", 4242);
    await regles.oublier();
    await regles.creer(factures);
    await regles.modifier("Ancienne", factures);
    await regles.activer("Factures", true);
    await regles.supprimer("Reçus & notes");
    await regles.reordonner(["B", "A"]);
    expect(
      appels.map(({ url, init }) => [
        init?.method,
        url,
        init?.body === undefined ? undefined : JSON.parse(String(init.body)),
      ]),
    ).toEqual([
      [
        "PUT",
        "/api/v1/rules/access",
        { token: "jeton", mail_hosting_id: 4242 },
      ],
      ["DELETE", "/api/v1/rules/access", undefined],
      ["POST", "/api/v1/rules", factures],
      ["PATCH", "/api/v1/rules", { ...factures, old_name: "Ancienne" }],
      [
        "PUT",
        "/api/v1/rules/activation",
        { name: "Factures", is_enabled: true },
      ],
      ["DELETE", "/api/v1/rules?name=Re%C3%A7us%20%26%20notes", undefined],
      ["PUT", "/api/v1/rules/order", { order: ["B", "A"] }],
    ]);
  });
});
