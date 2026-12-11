import { describe, expect, it, vi } from "vitest";
import { cherchable, deplacer, suggerer } from "./suggestions";

describe("cherchable", () => {
  it("garde une saisie qui a une lettre ou un chiffre, sans ses blancs de bord", () => {
    expect(cherchable("  Léa Riv ")).toBe("Léa Riv");
    expect(cherchable("7")).toBe("7");
    expect(cherchable("é")).toBe("é");
    for (const saisie of ["", "   ", "@.", " , ; ", "😀"])
      expect(cherchable(saisie)).toBeUndefined();
  });

  it("compte les caractères comme le serveur, jusqu’à 128", () => {
    // Un émoji compte pour un caractère, pas pour deux unités de code.
    const limite = `a${"😀".repeat(127)}`;
    expect(cherchable(limite)).toBe(limite);
    expect(cherchable(`${limite}b`)).toBeUndefined();
    expect(cherchable(` ${"é".repeat(128)} `)).toBe("é".repeat(128));
  });
});

describe("deplacer", () => {
  it("part du premier ou du dernier, puis boucle", () => {
    expect(deplacer(undefined, 3, 1)).toBe(0);
    expect(deplacer(undefined, 3, -1)).toBe(2);
    expect(deplacer(0, 3, 1)).toBe(1);
    expect(deplacer(2, 3, 1)).toBe(0);
    expect(deplacer(0, 3, -1)).toBe(2);
    expect(deplacer(2, 3, -1)).toBe(1);
  });
});

describe("suggerer", () => {
  const lea = { adresse: "lea@recette.test", nom: "Léa Rivière", envois: 3 };
  const zoe = { adresse: "zoe@recette.test", nom: null, envois: 1 };

  function repondre(corps: unknown) {
    const appels: { url: URL; init?: RequestInit }[] = [];
    vi.stubGlobal("fetch", async (adresse: string, init?: RequestInit) => {
      appels.push({ url: new URL(adresse, "http://pli.test"), init });
      return Response.json(corps);
    });
    return appels;
  }

  it("demande au compte actif ses destinataires et garde les suggestions bien formées", async () => {
    const appels = repondre({
      requete: "léa & co",
      suggestions: [
        lea,
        zoe,
        { adresse: "sans-nombre@recette.test", nom: null },
        { adresse: 3, nom: null, envois: 1 },
        { adresse: "nom@recette.test", nom: 4, envois: 1 },
        null,
      ],
    });
    const signal = new AbortController().signal;
    expect(await suggerer("léa & co", signal)).toEqual([lea, zoe]);
    expect(appels).toHaveLength(1);
    expect(appels[0].url.pathname).toBe("/api/v1/recipients/suggest");
    expect(appels[0].url.searchParams.get("q")).toBe("léa & co");
    expect([...appels[0].url.searchParams.keys()]).toEqual(["q"]);
    expect(appels[0].init?.method).toBe("GET");
    expect(appels[0].init?.signal).toBe(signal);
  });

  it("refuse une réponse qui ne porte pas sur la saisie", async () => {
    const signal = new AbortController().signal;
    for (const corps of [
      { requete: "lé", suggestions: [lea] },
      { requete: "léa", suggestions: {} },
      { requete: "léa" },
      null,
    ]) {
      repondre(corps);
      await expect(suggerer("léa", signal)).rejects.toThrow(
        "Réponse de suggestion inattendue.",
      );
    }
  });
});
