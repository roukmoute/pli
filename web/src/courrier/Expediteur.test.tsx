import { render } from "@solidjs/testing-library";
import { expect, it } from "vitest";
import type { Identite } from "../sync/identites";
import type { Redaction } from "../sync/redaction";
import { LigneExpediteur } from "./Expediteur";

function identite(id: number, adresse: string, par_defaut: boolean): Identite {
  return {
    id,
    nom: "",
    adresse,
    signature: { texte: "", html: "" },
    par_defaut,
  };
}

it("choisit l’identité par défaut, lue en premier, pour un brouillon qui n’en a retenu aucune", () => {
  // Un nouveau message ouvert avant la lecture des réglages n’a ni identité ni nom.
  const redaction = {
    contenu: () => ({}),
    expediteur: () => undefined,
  } as unknown as Redaction;
  const vue = render(() => (
    <LigneExpediteur
      redaction={redaction}
      identites={[
        identite(1, "noa@recette.test", true),
        identite(2, "atelier@recette.test", false),
      ]}
      adresse="noa@recette.test"
    />
  ));
  const de = vue.getByRole("combobox", { name: "De" }) as HTMLSelectElement;
  expect(de.value).toBe("noa@recette.test");
});
