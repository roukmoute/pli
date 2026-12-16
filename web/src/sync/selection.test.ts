import { flush } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { reponseRetenue } from "../../tests/reponse-retenue";
import { creerSelection } from "./selection";

function choisis(choix: ReturnType<typeof creerSelection>) {
  flush();
  return [...choix.choisis()];
}

function echecs(choix: ReturnType<typeof creerSelection>) {
  flush();
  return choix.echecs();
}

it("retire le lot de la sélection dès le geste et y ramène les fils refusés", async () => {
  const retenue = reponseRetenue<string[]>();
  const lancer = vi.fn(() => retenue.promise);
  const choix = creerSelection(lancer);
  expect(echecs(choix)).toBe(0);
  choix.cocher(["a", "b", "c", "d"], true);
  choix.cocher(["d"], false);
  expect(choisis(choix)).toEqual(["a", "b", "c"]);
  await choix.marquer([], "lu", false);
  expect(lancer).not.toHaveBeenCalled();
  // Le fil d fait partie du lot sans être coché : un refus ne le sélectionne pas.
  const ecriture = choix.marquer(["a", "b", "d"], "lu", true);
  expect(lancer.mock.calls).toEqual([["lu", ["a", "b", "d"]]]);
  expect(choisis(choix)).toEqual(["c"]);
  expect(echecs(choix)).toBe(0);
  retenue.resolve(["b", "d"]);
  await ecriture;
  expect(choisis(choix)).toEqual(["c", "b"]);
  expect(echecs(choix)).toBe(2);
});

it("additionne les refus des actions lancées depuis le dernier geste", async () => {
  const premiere = reponseRetenue<string[]>();
  const seconde = reponseRetenue<string[]>();
  const lancer = vi
    .fn()
    .mockReturnValueOnce(Promise.resolve(["a"]))
    .mockReturnValueOnce(premiere.promise)
    .mockReturnValueOnce(seconde.promise);
  const choix = creerSelection(lancer);
  choix.cocher(["a", "b"], true);
  flush();
  await choix.marquer(["a"], "etoile", false);
  expect(lancer.mock.calls).toEqual([["sans_etoile", ["a"]]]);
  // L’étoile ne touche pas à la sélection.
  expect(choisis(choix)).toEqual(["a", "b"]);
  expect(echecs(choix)).toBe(1);
  // Un nouveau geste efface l’annonce précédente.
  const lue = choix.marquer(["a", "b"], "lu", false);
  expect(echecs(choix)).toBe(0);
  const etoilee = choix.marquer(["b"], "etoile", true);
  expect(lancer.mock.calls.slice(1)).toEqual([
    ["non_lu", ["a", "b"]],
    ["etoile", ["b"]],
  ]);
  premiere.resolve(["a", "b"]);
  await lue;
  expect(echecs(choix)).toBe(2);
  seconde.resolve(["b"]);
  await etoilee;
  expect(echecs(choix)).toBe(3);
  expect(choisis(choix)).toEqual(["a", "b"]);
});

it("retire les fils archivés de la sélection et n’y ramène que les fils refusés", async () => {
  const retenue = reponseRetenue<string[]>();
  const lancer = vi.fn(
    (_type: string, _ids: string[], _dossier?: number) => retenue.promise,
  );
  const choix = creerSelection(lancer);
  choix.cocher(["a", "b", "c"], true);
  flush();
  await choix.partir("archiver", []);
  expect(lancer).not.toHaveBeenCalled();
  const ecriture = choix.partir("archiver", ["a", "b", "d"]);
  expect(lancer.mock.calls).toEqual([
    ["archiver", ["a", "b", "d"], undefined, undefined],
  ]);
  expect(choisis(choix)).toEqual(["c"]);
  expect(echecs(choix)).toBe(0);
  retenue.resolve(["b", "d"]);
  await ecriture;
  // Le fil d n’était pas coché : refusé, il est proposé à la reprise comme b.
  expect(choisis(choix)).toEqual(["c", "b", "d"]);
  expect(echecs(choix)).toBe(2);
});

it("transmet le dossier choisi pour une restauration sans origine", async () => {
  const lancer = vi.fn(
    async (_type: string, _ids: string[], _dossier?: number) => ["b"],
  );
  const choix = creerSelection(lancer);
  await choix.partir("restaurer", ["a", "b"], 7);
  expect(lancer.mock.calls).toEqual([["restaurer", ["a", "b"], 7, undefined]]);
  expect(choisis(choix)).toEqual(["b"]);
  expect(echecs(choix)).toBe(1);
});

it("transmet la liste d’arrivée d’un changement de destination", async () => {
  const lancer = vi.fn(
    async (
      _type: string,
      _ids: string[],
      _dossier?: number,
      _vers?: string,
    ) => [],
  );
  const choix = creerSelection(lancer);
  await choix.partir("changer_destination", ["a"], undefined, "flux");
  expect(lancer.mock.calls).toEqual([
    ["changer_destination", ["a"], undefined, "flux"],
  ]);
});

it("annonce un vidage que la messagerie n’a pas entièrement confirmé", async () => {
  const lancer = vi
    .fn<(type: string, ids: string[]) => Promise<string[]>>()
    .mockResolvedValue([])
    .mockResolvedValueOnce(["a"])
    .mockResolvedValueOnce(["dossier/8"]);
  const choix = creerSelection(lancer);
  const refus = () => {
    flush();
    return choix.vidageRefuse();
  };
  expect(refus()).toBe(false);
  await choix.partir("corbeille", ["a"]);
  expect(echecs(choix)).toBe(1);
  // Un vidage efface l’annonce précédente, puis signale son propre refus.
  await choix.vider("dossier/8");
  expect(lancer.mock.calls[1]).toEqual(["vider_dossier", ["dossier/8"]]);
  expect(echecs(choix)).toBe(0);
  expect(refus()).toBe(true);
  await choix.vider("dossier/8");
  expect(refus()).toBe(false);
  await choix.vider("dossier/8");
  await choix.partir("corbeille", ["a"]);
  expect(refus()).toBe(false);
});

it("efface l’annonce d’un vidage refusé dès que le suivant part", async () => {
  const retenue = reponseRetenue<string[]>();
  const lancer = vi
    .fn<(type: string, ids: string[]) => Promise<string[]>>()
    .mockResolvedValueOnce(["dossier/8"])
    .mockReturnValueOnce(retenue.promise);
  const choix = creerSelection(lancer);
  await choix.vider("dossier/8");
  flush();
  expect(choix.vidageRefuse()).toBe(true);
  const reprise = choix.vider("dossier/8");
  flush();
  // La messagerie n’a pas encore répondu : plus rien n’est annoncé.
  expect(choix.vidageRefuse()).toBe(false);
  retenue.resolve([]);
  await reprise;
  flush();
  expect(choix.vidageRefuse()).toBe(false);
});

it("copie les fils sans toucher à leur coche et rend les fils refusés", async () => {
  const lancer = vi
    .fn<(type: string, ids: string[], dossier?: number) => Promise<string[]>>()
    .mockResolvedValue([])
    .mockResolvedValueOnce(["b"])
    .mockResolvedValueOnce(["a"]);
  const choix = creerSelection(lancer);
  choix.cocher(["a", "b"], true);
  flush();
  expect(await choix.copier([], 7)).toEqual([]);
  expect(lancer).not.toHaveBeenCalled();
  expect(await choix.copier(["a", "b", "c"], 7)).toEqual(["b"]);
  expect(lancer.mock.calls).toEqual([["copier", ["a", "b", "c"], 7]]);
  // Les fils copiés restent dans leur liste, cochés comme avant.
  expect(choisis(choix)).toEqual(["a", "b"]);
  expect(echecs(choix)).toBe(1);
  // Un déplacement rend aussi ses refus à qui l’a lancé.
  expect(await choix.partir("deplacer", ["a", "b"], 7)).toEqual(["a"]);
  expect(await choix.partir("deplacer", [], 7)).toEqual([]);
  expect(choisis(choix)).toEqual(["a"]);
});

describe("Cocher une plage", () => {
  const ordre = ["a", "b", "c", "d", "e"];
  const trie = (choix: ReturnType<typeof creerSelection>) =>
    choisis(choix).sort();

  it("part de la dernière ligne touchée, et reculer réduit la plage ou la retourne", () => {
    const choix = creerSelection(vi.fn());
    choix.basculer("b", true);
    flush();
    choix.etendre(ordre, "d");
    expect(trie(choix)).toEqual(["b", "c", "d"]);
    choix.etendre(ordre, "a");
    expect(trie(choix)).toEqual(["a", "b"]);
  });

  it("garde les lignes cochées avant la plage quand elle recule", () => {
    const choix = creerSelection(vi.fn());
    choix.basculer("d", true);
    flush();
    choix.basculer("a", true);
    flush();
    choix.etendre(ordre, "e");
    expect(trie(choix)).toEqual(["a", "b", "c", "d", "e"]);
    choix.etendre(ordre, "b");
    expect(trie(choix)).toEqual(["a", "b", "d"]);
  });

  it("part de la ligne donnée quand la dernière touchée n’est pas dans la liste", () => {
    const choix = creerSelection(vi.fn());
    choix.basculer("z", true);
    flush();
    choix.etendre(ordre, "c", "b");
    expect(trie(choix)).toEqual(["b", "c", "z"]);
  });

  it("ne coche rien vers une ligne absente de la liste", () => {
    const choix = creerSelection(vi.fn());
    choix.etendre(ordre, "y", "c");
    expect(choisis(choix)).toEqual([]);
  });

  it("vide la sélection, et la plage suivante part de la ligne donnée", () => {
    const choix = creerSelection(vi.fn());
    choix.basculer("a", true);
    flush();
    choix.etendre(ordre, "c");
    choix.aucun();
    expect(choisis(choix)).toEqual([]);
    choix.etendre(ordre, "e", "d");
    expect(trie(choix)).toEqual(["d", "e"]);
  });
});

it("range les fils dans une pile, hors de la sélection, et y ramène les fils refusés", async () => {
  const lancer = vi.fn(async () => ["b"]);
  const choix = creerSelection(lancer);
  choix.cocher(["a", "b", "c"], true);
  expect(await choix.empiler(["a", "b"], "de_cote")).toEqual(["b"]);
  expect(lancer).toHaveBeenCalledWith(
    "marquer_pile",
    ["a", "b"],
    undefined,
    undefined,
    "de_cote",
  );
  expect(choisis(choix).sort()).toEqual(["b", "c"]);
  // Sans fil, rien ne part.
  expect(await choix.empiler([], "de_cote")).toEqual([]);
  expect(lancer).toHaveBeenCalledTimes(1);
});
