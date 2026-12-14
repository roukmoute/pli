import { flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import {
  creerModele,
  creerModeles,
  lireModeles,
  type Modele,
  modifierModele,
  supprimerModele,
} from "./modeles";

const modele = (nom: string, id = nom): Modele => ({
  id,
  nom,
  objet: `Objet ${nom}`,
  texte: `Texte ${nom}`,
  html: `<p>${nom}</p>`,
  modifie: 1,
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it("lit, crée, modifie et supprime les modèles par l’API", async () => {
  const appels: { url: string; init: RequestInit }[] = [];
  let reponse: () => Response = () =>
    Response.json({ modeles: [modele("Relance")] });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      appels.push({ url, init });
      return reponse();
    }),
  );
  expect(await lireModeles()).toEqual([modele("Relance")]);
  reponse = () => Response.json(modele("Neuf"), { status: 201 });
  const contenu = { nom: "Neuf", objet: "", texte: "", html: "" };
  expect(await creerModele(contenu)).toEqual(modele("Neuf"));
  await modifierModele("a/b", contenu);
  reponse = () => new Response(null, { status: 204 });
  await supprimerModele("a/b");
  expect(appels.map(({ url, init }) => [url, init.method, init.body])).toEqual([
    ["/api/v1/templates", "GET", undefined],
    ["/api/v1/templates", "POST", JSON.stringify(contenu)],
    ["/api/v1/templates/a%2Fb", "PUT", JSON.stringify(contenu)],
    ["/api/v1/templates/a%2Fb", "DELETE", undefined],
  ]);
  for (const corps of [
    null,
    {},
    { modeles: {} },
    { modeles: [null] },
    { modeles: [{ ...modele("x"), html: null }] },
    { modeles: [{ ...modele("x"), id: 3 }] },
  ]) {
    reponse = () => Response.json(corps);
    await expect(lireModeles()).rejects.toThrow(
      "Réponse des modèles inattendue.",
    );
  }
});

it("tient la liste à jour, par nom, après chaque enregistrement", async () => {
  const acces = {
    lire: vi.fn(async () => [modele("Bilan", "b"), modele("relance", "r")]),
    creer: vi.fn(async (c: { nom: string }) => modele(c.nom, "n")),
    modifier: vi.fn(async (id: string, c: { nom: string }) =>
      modele(c.nom, id),
    ),
    supprimer: vi.fn(async () => {}),
  };
  const liste = creerModeles(acces);
  expect(liste.valeur()).toBeUndefined();
  await liste.charger();
  const noms = () => (liste.valeur() ?? []).map((m) => m.nom);
  expect(noms()).toEqual(["Bilan", "relance"]);
  await liste.creer({ nom: "accueil", objet: "", texte: "", html: "" });
  flush();
  expect(noms()).toEqual(["accueil", "Bilan", "relance"]);
  await liste.modifier("b", { nom: "Zèbre", objet: "", texte: "", html: "" });
  flush();
  expect(noms()).toEqual(["accueil", "relance", "Zèbre"]);
  expect(acces.modifier).toHaveBeenCalledWith(
    "b",
    expect.objectContaining({ nom: "Zèbre" }),
  );
  await liste.supprimer("r");
  flush();
  expect(noms()).toEqual(["accueil", "Zèbre"]);
  expect(acces.supprimer).toHaveBeenCalledWith("r");
  // Un refus du serveur laisse la liste telle qu’elle était.
  acces.creer.mockRejectedValueOnce(new Error("refus"));
  await expect(
    liste.creer({ nom: "x", objet: "", texte: "", html: "" }),
  ).rejects.toThrow("refus");
  expect(noms()).toEqual(["accueil", "Zèbre"]);
});
