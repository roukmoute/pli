import { flush } from "solid-js";
import { expect, it, vi } from "vitest";
import { reponseRetenue } from "../../tests/reponse-retenue";
import { actionsUnifiees, cheminDuFil, grouper } from "./actions-unifiees";
import { confirmerBoite } from "./onglet";
import type { BoiteReception, FilRecu, PageCommune } from "./reception-unifiee";

const boite = (id: number): BoiteReception => ({
  id,
  adresse: `compte${id}@recette.test`,
  etiquette: { nom: `Compte ${id}`, couleur: 0 },
  revision: id,
  total: 1,
  en_attente: 0,
});
function fil(compte: number, id: string, date: number): FilRecu {
  return {
    compte,
    id,
    date,
    objet: id,
    expediteur: { nom: null, adresse: null },
    extrait: "",
    nombre_messages: 1,
    non_lu: true,
    etoile: false,
    piece_jointe: false,
    repondu: false,
    transfere: false,
  };
}
const f1 = fil(1, "x:y", 90),
  f2 = fil(2, "x:y", 90);
const page: PageCommune = {
  taille: 30,
  boites: [boite(1), boite(2)],
  nouveaux: [fil(1, "a", 91), f2, fil(1, "z", 90), f1],
  deja_vus: [],
  total: 4,
  curseur_suivant: null,
};
function recu(resultats: [string, string][]) {
  return Response.json({
    etat: "confirmee",
    revision: 8,
    resultats: resultats.map(([id, etat]) => ({ id, etat })),
  });
}

it("préserve les identifiants identiques et l’ordre de la Réception", () => {
  const actions = actionsUnifiees(vi.fn(), () => page.boites);
  expect(actions.lignes(page.nouveaux).map((f) => f.id)).toEqual([
    "1:a",
    "2:x:y",
    "1:z",
    "1:x:y",
  ]);
  expect([...grouper(["1:x:y", "2:x:y", "1:a"])]).toEqual([
    [1, ["x:y", "a"]],
    [2, ["x:y"]],
  ]);
});

it("adresse chaque lot à sa messagerie et conserve sélection et échec par fil", async () => {
  const attendre = reponseRetenue();
  const fetch = vi
    .fn()
    .mockReturnValueOnce(attendre.promise)
    .mockResolvedValueOnce(recu([["x:y", "refuse"]]));
  vi.stubGlobal("fetch", fetch);
  confirmerBoite(9);
  const actualiser = vi.fn().mockResolvedValue(undefined);
  const terminer = vi.fn();
  const commencer = vi.fn(() => terminer);
  const a = actionsUnifiees(
    actualiser,
    () => page.boites,
    undefined,
    "reception",
    commencer,
  );
  const ids = ["1:x:y", "2:x:y", "3:retire"];
  a.selection.cocher(ids, true);
  const action = a.selection.partir("archiver", ids);
  flush();
  expect(a.lignes(page.nouveaux).map((f) => f.id)).toEqual(["1:a", "1:z"]);
  expect(
    fetch.mock.calls.map(([url, o]) => [
      url,
      new Headers(o.headers).get("X-Pli-Compte"),
      JSON.parse(o.body).cibles,
    ]),
  ).toEqual([
    ["/api/v1/operations", "1", ["x:y"]],
    ["/api/v1/operations", "2", ["x:y"]],
  ]);
  expect(terminer).not.toHaveBeenCalled();
  attendre.resolve(recu([["x:y", "confirme"]]));
  await action;
  expect(commencer.mock.calls).toEqual([
    [{ type: "archiver", pile: undefined }],
  ]);
  expect(terminer.mock.calls).toEqual([[1]]);
  expect([...a.selection.choisis()].sort()).toEqual(["2:x:y", "3:retire"]);
  expect(a.selection.echecs()).toBe(2);
  expect(actualiser).toHaveBeenCalledTimes(2);
  confirmerBoite();
});

it("projette l’étoile, la lecture et la corbeille uniquement pour la cible en attente", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const a = actionsUnifiees(
    async () => {},
    () => page.boites,
  );
  for (const type of ["etoile", "lu", "corbeille"] as const) {
    const attente = reponseRetenue();
    fetch.mockReturnValueOnce(attente.promise);
    const id = "2:x:y";
    const fin =
      type === "corbeille"
        ? a.selection.partir("corbeille", [id])
        : a.selection.marquer([id], type, true);
    flush();
    const lignes = a.lignes(page.nouveaux);
    expect(lignes.find((f) => f.id === "1:x:y")).toMatchObject({
      non_lu: true,
      etoile: false,
    });
    const cible = lignes.find((f) => f.id === id);
    if (type === "corbeille") expect(cible).toBeUndefined();
    else if (type === "lu")
      expect(cible).toMatchObject({ non_lu: false, attente: { lu: true } });
    else
      expect(cible).toMatchObject({ etoile: true, attente: { etoile: true } });
    attente.resolve(recu([["x:y", "confirme"]]));
    await fin;
  }
});

it("retire les fils d’une boîte absente du périmètre courant même dans une ancienne page", () => {
  const actions = actionsUnifiees(vi.fn(), () => [boite(1)]);
  const lignes = actions.lignes(page.nouveaux);
  expect(lignes.map((f) => f.id)).toEqual(["1:a", "1:z", "1:x:y"]);
  expect(lignes.every((f) => f.adresse === boite(1).adresse)).toBe(true);
});

it("désigne ses cibles dans sa vue et classe vers la destination choisie", async () => {
  const attendre = reponseRetenue();
  const fetch = vi.fn().mockReturnValue(attendre.promise);
  vi.stubGlobal("fetch", fetch);
  const a = actionsUnifiees(
    vi.fn().mockResolvedValue(undefined),
    () => page.boites,
    undefined,
    "flux",
  );
  const classement = a.selection.partir(
    "changer_destination",
    ["2:x:y"],
    undefined,
    "justificatifs",
  );
  // Classée ailleurs, la lettre quitte la liste dès le geste.
  flush();
  expect(a.lignes(page.nouveaux).map((f) => f.id)).toEqual([
    "1:a",
    "1:z",
    "1:x:y",
  ]);
  attendre.resolve(recu([["x:y", "confirme"]]));
  await classement;
  const [url, options] = fetch.mock.calls[0];
  expect(url).toBe("/api/v1/operations");
  expect(new Headers(options.headers).get("X-Pli-Compte")).toBe("2");
  expect(JSON.parse(options.body)).toMatchObject({
    type: "changer_destination",
    vue: "flux",
    cibles: ["x:y"],
    vers: "justificatifs",
  });
});

it("ouvre un fil réuni sur sa lettre quand elle est connue", () => {
  expect(cheminDuFil({ original: "x/y", message: "1-2" })).toBe(
    "/fil/x%2Fy/message/1-2",
  );
  expect(cheminDuFil({ original: "x/y" })).toBe("/fil/x%2Fy");
});

it("retire immédiatement le fil à traiter de la seule Réception et le restitue après refus", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  for (const [vue, pile, absent] of [
    ["reception", "repondre_plus_tard", true],
    ["reception", "de_cote", false],
    ["flux", "repondre_plus_tard", false],
  ] as const) {
    const actions = actionsUnifiees(
      async () => {},
      () => page.boites,
      undefined,
      vue,
    );
    const attente = reponseRetenue();
    fetch.mockReturnValueOnce(attente.promise);
    const fin = actions.selection.empiler(["2:x:y"], pile);
    flush();
    const ids = () => actions.lignes(page.nouveaux).map((f) => f.id);
    expect(ids().includes("2:x:y")).toBe(!absent);
    expect(ids()).toContain("1:x:y");
    attente.resolve(recu([["x:y", "absent"]]));
    await fin;
    flush();
    expect(ids()).toContain("2:x:y");
  }
});
