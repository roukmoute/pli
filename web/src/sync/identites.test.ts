import { flush } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import {
  blocHtml,
  blocTexte,
  creerReglagesRedaction,
  type Identite,
  libelleIdentite,
  modeleNouveau,
  type Reglages,
} from "./identites";

function identite(
  id: number,
  adresse: string,
  par_defaut: boolean,
  nom = "",
  texte = "",
  html = "",
): Identite {
  return { id, nom, adresse, signature: { texte, html }, par_defaut };
}

const ALICE = identite(
  1,
  "alice@recette.test",
  true,
  "Alice Martin",
  "Alice\nAtelier",
  "<p>Alice <b>Atelier</b></p>",
);

describe("signature", () => {
  it("se place sous la ligne de saisie après le séparateur", () => {
    expect(blocTexte(ALICE.signature)).toBe("\n\n-- \nAlice\nAtelier");
    expect(blocHtml(ALICE.signature)).toBe(
      "<div>-- <br><p>Alice <b>Atelier</b></p></div>",
    );
  });

  it("reprend son texte échappé quand elle n’a pas de HTML", () => {
    const signature = { texte: "A <b> & co\nB", html: "" };
    expect(blocHtml(signature)).toBe(
      "<div>-- <br>A &lt;b&gt; &amp; co<br>B</div>",
    );
  });

  it("n’ajoute rien quand elle est vide", () => {
    const vide = { texte: "", html: "" };
    expect([blocTexte(vide), blocHtml(vide)]).toEqual(["", ""]);
  });

  it("nomme l’identité par son nom affiché puis son adresse", () => {
    expect(libelleIdentite(ALICE)).toBe("Alice Martin <alice@recette.test>");
    expect(libelleIdentite({ nom: "", adresse: "bob@recette.test" })).toBe(
      "bob@recette.test",
    );
  });
});

describe("modeleNouveau", () => {
  const reglages = (format: "html" | "texte", ...liste: Identite[]) => ({
    identites: liste,
    preferences: { format, raccourci_envoi: false },
  });

  it("prend l’identité par défaut, sa signature et le format choisi", () => {
    const autre = identite(2, "atelier@recette.test", false, "Atelier", "A");
    expect(modeleNouveau(reglages("html", autre, ALICE))).toEqual({
      destinataires: { to: [], cc: [], bcc: [] },
      objet: "",
      texte: "\n\n-- \nAlice\nAtelier",
      html: "<p><br></p><div>-- <br><p>Alice <b>Atelier</b></p></div>",
      identite: "alice@recette.test",
      format: "html",
    });
    expect(modeleNouveau(reglages("texte", ALICE))).toMatchObject({
      texte: "\n\n-- \nAlice\nAtelier",
      html: "",
      format: "texte",
    });
  });

  it("part vide sans signature, et sans identité ne propose rien", () => {
    const nue = identite(3, "noa@recette.test", true);
    expect(modeleNouveau(reglages("html", nue))).toMatchObject({
      texte: "",
      html: "",
      identite: "noa@recette.test",
    });
    // Sans identité par défaut, la première de la liste signe.
    expect(
      modeleNouveau(reglages("html", { ...nue, par_defaut: false })),
    ).toMatchObject({ identite: "noa@recette.test" });
    expect(modeleNouveau(reglages("html"))).toBeUndefined();
  });
});

describe("creerReglagesRedaction", () => {
  function acces() {
    return {
      lister: vi.fn(async () => [ALICE]),
      modifier: vi.fn(),
      preferences: vi.fn(async () => ({
        format: "texte" as const,
        raccourci_envoi: true,
      })),
      regler: vi.fn(),
    };
  }

  it("lit les réglages une fois pour le modèle et les partage", async () => {
    const api = acces();
    const reglages = creerReglagesRedaction(api);
    expect([reglages.identites(), reglages.preferences()]).toEqual([
      [],
      undefined,
    ]);
    expect(await reglages.modele()).toMatchObject({
      identite: "alice@recette.test",
      format: "texte",
      html: "",
    });
    await reglages.assurer();
    await reglages.modele();
    expect(api.lister).toHaveBeenCalledTimes(1);
    expect(api.preferences).toHaveBeenCalledTimes(1);
    expect(reglages.identites()).toEqual([ALICE]);
    expect(reglages.preferences()).toEqual({
      format: "texte",
      raccourci_envoi: true,
    });
  });

  it("ne propose pas de modèle quand les réglages sont illisibles", async () => {
    const api = acces();
    api.lister.mockRejectedValueOnce(new Error("Hors ligne"));
    const reglages = creerReglagesRedaction(api);
    expect(await reglages.modele()).toBeUndefined();
    expect(reglages.etat().statut).toBe("erreur");
  });

  it("remplace les réglages par ceux que le serveur a enregistrés", async () => {
    const reglages = creerReglagesRedaction(acces());
    const enregistres: Reglages = {
      identites: [{ ...ALICE, nom: "Alice M." }],
      preferences: { format: "html", raccourci_envoi: false },
    };
    reglages.remplacer(enregistres);
    flush();
    expect(reglages.identites()[0].nom).toBe("Alice M.");
    expect(await reglages.modele()).toMatchObject({ format: "html" });
  });
});
