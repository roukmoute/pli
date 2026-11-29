import { describe, expect, it } from "vitest";
import { adresseValide, ecrireAdresse, lireAdresses } from "./adresses";

describe("lireAdresses", () => {
  it("lit un collage de plusieurs destinataires avec leurs noms accentués", () => {
    expect(
      lireAdresses('"Zoé Müller" <zoe@exemple.test>, bob@exemple.test'),
    ).toEqual([
      { address: "zoe@exemple.test", name: "Zoé Müller" },
      { address: "bob@exemple.test", name: null },
    ]);
  });

  it("sépare par virgule, point-virgule ou retour à la ligne, hors des guillemets", () => {
    expect(
      lireAdresses(
        'Léa Durand <lea@exemple.test>;\n "Müller, Zoé \\"Zo\\"" <zoe@exemple.test>\n<seule@exemple.test> , \n;carla@exemple.test',
      ),
    ).toEqual([
      { address: "lea@exemple.test", name: "Léa Durand" },
      { address: "zoe@exemple.test", name: 'Müller, Zoé "Zo"' },
      { address: "seule@exemple.test", name: null },
      { address: "carla@exemple.test", name: null },
    ]);
  });

  it("garde une saisie incomplète pour qu’elle soit corrigée", () => {
    expect(lireAdresses("zoe@, Zoé <zoe@exemple.test")).toEqual([
      { address: "zoe@", name: null },
      { address: "Zoé <zoe@exemple.test", name: null },
    ]);
    expect(lireAdresses('"zoe"@exemple.test')).toEqual([
      { address: '"zoe"@exemple.test', name: null },
    ]);
  });

  it("ignore les éléments sans adresse", () => {
    expect(lireAdresses("")).toEqual([]);
    expect(lireAdresses(" , ;\n")).toEqual([]);
    expect(lireAdresses("Zoé <>, <  >")).toEqual([]);
  });
});

describe("ecrireAdresse", () => {
  it("rend une écriture que la lecture retrouve à l’identique", () => {
    const contacts = [
      { address: "zoe@exemple.test", name: 'Müller, Zoé "Zo" \\ fin' },
      { address: "bob@exemple.test", name: null },
    ];
    expect(contacts.map(ecrireAdresse)).toEqual([
      '"Müller, Zoé \\"Zo\\" \\\\ fin" <zoe@exemple.test>',
      "bob@exemple.test",
    ]);
    expect(lireAdresses(contacts.map(ecrireAdresse).join(", "))).toEqual(
      contacts,
    );
  });
});

describe("adresseValide", () => {
  it("accepte une adresse complète, accents compris", () => {
    for (const adresse of [
      "zoe@exemple.test",
      "zoé.müller+pli@exemple.test",
      "z@a.b",
      "zoe@sous.exemple.test",
    ])
      expect(adresseValide(adresse), adresse).toBe(true);
  });

  it("refuse ce que le serveur n’écrirait pas dans la lettre", () => {
    for (const adresse of [
      "",
      "zoe",
      "@exemple.test",
      "zoe@",
      "zoe@exemple",
      "zoe@exemple.",
      "zoe@.test",
      "zoe@exemple..test",
      "zo e@exemple.test",
      "zo\u007fe@exemple.test",
      "zo,e@exemple.test",
      "zoe@exem ple.test",
      "zoe@exemple.te<st",
      "zoe@bob@exemple.test",
      '"zoe"@exemple.test',
    ])
      expect(adresseValide(adresse), adresse).toBe(false);
  });
});
