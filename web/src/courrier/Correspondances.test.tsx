import { fireEvent, render } from "@solidjs/testing-library";
import { expect, it, vi } from "vitest";
import type { Resultat } from "../sync/recherche";
import {
  Correspondants,
  correspondants,
  motsVisibles,
  Passage,
} from "./Correspondances";

const lettre = (nom: string | null, adresse: string | null): Resultat => ({
  fil: "1",
  message: "1-1-2",
  expediteur: { nom, adresse },
  date: 100,
  dossier: 1,
  objet: "Miel",
  extrait: "",
  trouvees: 1,
  non_lu: false,
});

it("compare les mots sans accents et garde le texte et les balises comme texte", () => {
  const mots = motsVisibles({
    requete: "Eté ETE e",
    perimetre: "tout",
    tri: false,
    filtres: {
      sans: "abeille",
      aussi: "Léa",
      expression: "au jardin",
      expediteur: "noa",
      objet: "miel",
      texte: "pollen",
      destinataire: "alice",
      piece: "plan",
    },
  });
  expect(mots).toEqual([
    "ete",
    "e",
    "lea",
    "au",
    "jardin",
    "miel",
    "noa",
    "pollen",
    "alice",
    "plan",
  ]);
  const texte = "Été été <img> E Eaux Abeille Jardins";
  const { container } = render(() => <Passage texte={texte} mots={mots} />);
  expect(container.textContent).toBe(texte);
  expect(container.querySelector("img")).toBeNull();
  expect(
    [...container.querySelectorAll("mark")].map((e) => e.textContent),
  ).toEqual(["Été", "été", "E", "Jardins"]);
});

it("déduplique les adresses trouvées dans les messages, garde la plus récente et s’arrête à quatre", () => {
  const liste = [
    lettre("Été", null),
    lettre("Été", "the@recette.test"),
    lettre("été 2", "The@recette.test"),
    lettre("Autre", "a@recette.test"),
    lettre("Été", "b@autre.test"),
    lettre(null, "ete@recette.test"),
    ...["c", "d", "e"].map((x) => lettre("été", `${x}@recette.test`)),
  ];
  expect(correspondants(liste, "...")).toEqual([]);
  const personnes = correspondants(liste, "ete rece");
  expect(personnes.map((p) => p.adresse)).toEqual([
    "the@recette.test",
    "ete@recette.test",
    "c@recette.test",
    "d@recette.test",
  ]);
  expect(personnes[0].nom).toBe("Été");
  const vue = render(() => (
    <Correspondants
      mots={["ete"]}
      demande={{ requete: "été", perimetre: "tout", tri: false }}
      resultats={liste}
      filtrer={vi.fn()}
    />
  ));
  expect(vue.getAllByRole("button")).toHaveLength(4);
  expect(vue.getByTitle("ete@recette.test").textContent).toBe(
    "ete@recette.test",
  );
});

it("repart de l’index local avec la bonne adresse et masque les suggestions après le choix", () => {
  const demande = {
    requete: "miel",
    perimetre: "tout" as const,
    tri: false,
    filtres: { aussi: "pot" },
    enLigne: true,
  };
  const lettreTrouvee = lettre("Du miel", "miel@recette.test");
  const filtrer = vi.fn();
  const vue = render(() => (
    <Correspondants
      mots={["miel"]}
      demande={demande}
      resultats={[lettreTrouvee]}
      filtrer={filtrer}
    />
  ));
  fireEvent.click(vue.getByRole("button"));
  const choix = {
    ...demande,
    enLigne: false,
    filtres: { aussi: "pot", expediteur: "miel@recette.test" },
  };
  expect(filtrer).toHaveBeenCalledWith(choix);
  vue.unmount();
  const precise = render(() => (
    <Correspondants
      mots={["miel"]}
      demande={choix}
      resultats={[lettreTrouvee]}
      filtrer={filtrer}
    />
  ));
  expect(precise.queryByRole("heading")).toBeNull();
  expect(precise.queryByRole("button")).toBeNull();
});
