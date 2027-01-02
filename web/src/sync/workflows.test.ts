import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { reponseRetenue } from "../../tests/reponse-retenue";
import type { request } from "./api";
import { creerWorkflows } from "./workflows";

const a = { id: 6, adresse: "a@recette.test" };
const b = { id: 8, adresse: "b@recette.test" };
const tableau = (id: number) => ({
  id,
  nom: "Ventes",
  etapes: [{ id, nom: "Livré", fils: ["un"] }],
});

function session() {
  const [boites, definir] = createSignal<(typeof a)[] | null>();
  const appel = vi.fn<typeof request>();
  const retour = vi.fn();
  const app = createRoot((demonter) => ({
    fermer: demonter,
    suivi: creerWorkflows(
      a,
      boites,
      () => retour,
      () => appel,
    ),
  }));
  flush();
  return { ...app, appel, retour, definir };
}
afterEach(() => vi.restoreAllMocks());

it("indexe séparément les fils homonymes, écarte une boîte retirée et oublie sa lecture en cours", async () => {
  const { suivi, appel, definir, fermer } = session();
  expect(appel).not.toHaveBeenCalled();
  appel
    .mockResolvedValueOnce(Response.json([tableau(1), tableau(2)]))
    .mockResolvedValueOnce(Response.json([tableau(3)]));
  definir([a, b]);
  flush();
  await vi.waitFor(() => {
    flush();
    expect(suivi.index().size).toBe(2);
  });
  expect(
    suivi
      .index()
      .get("6:un")
      ?.map((l) => l.workflow.id),
  ).toEqual([1, 2]);
  expect(suivi.index().get("8:un")?.[0].workflow.id).toBe(3);
  const lecture = reponseRetenue();
  appel.mockReturnValueOnce(lecture.promise);
  const fin = suivi.relire(8);
  const signal = appel.mock.calls.at(-1)?.[3];
  appel.mockResolvedValueOnce(Response.json([]));
  definir([a]);
  flush();
  expect(signal?.aborted).toBe(true);
  lecture.resolve(Response.json([tableau(3)]));
  await fin;
  flush();
  expect(suivi.index().has("8:un")).toBe(false);
  fermer();
});

it("conserve l’écriture plus récente, même si le serveur termine une lecture après elle", async () => {
  const { suivi, appel, retour, definir, fermer } = session();
  const lecture = reponseRetenue();
  const ecriture = reponseRetenue();
  appel
    .mockReturnValueOnce(lecture.promise)
    .mockReturnValueOnce(ecriture.promise);
  definir(null);
  flush();
  const creer = () =>
    suivi.agir(6, { action: "creer", nom: "Ventes" }, "workflowCreated");
  const fin = creer();
  flush();
  expect(suivi.occupe()).toBe(true);
  await creer();
  expect(appel).toHaveBeenCalledTimes(2);
  ecriture.resolve(Response.json([tableau(5)]));
  await fin;
  expect(retour).toHaveBeenCalledWith({ avis: "workflowCreated" });
  lecture.resolve(Response.json([]));
  await new Promise((resolve) => setTimeout(resolve, 0));
  flush();
  expect(suivi.occupe()).toBe(false);
  expect(suivi.index().get("6:un")?.[0].etape.id).toBe(5);
  fermer();
});

it("garde le dernier état connu en cas de panne et propose de réessayer", async () => {
  const { suivi, appel, retour, fermer } = session();
  appel.mockResolvedValueOnce(Response.json([tableau(3)]));
  await suivi.relire(6);
  appel
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce(Response.json({}));
  await suivi.agir(6, { action: "supprimer", workflow: 3 }, "workflowDeleted");
  await vi.waitFor(() => {
    flush();
    expect(suivi.liste()[0].catalogue?.erreur).toBe(true);
  });
  expect(suivi.index().get("6:un")?.[0].etape.id).toBe(3);
  expect(suivi.echec()).toBe(true);
  expect(retour).toHaveBeenCalledWith({ avis: "workflowError" });
  appel.mockResolvedValueOnce(Response.json([]));
  await suivi.agir(6, { action: "supprimer", workflow: 3 }, "workflowDeleted");
  flush();
  expect(suivi.echec()).toBe(false);
  expect(suivi.index().size).toBe(0);
  fermer();
});

it("ne confirme plus un classement après fermeture de la session", async () => {
  const { suivi, appel, retour, fermer } = session();
  const ecriture = reponseRetenue();
  appel.mockReturnValueOnce(ecriture.promise);
  const fin = suivi.agir(
    6,
    { action: "classer", etape: 3, fils: ["un"] },
    "workflowAssigned",
  );
  fermer();
  flush();
  expect(appel.mock.calls[0][3]?.aborted).toBe(true);
  ecriture.resolve(Response.json([tableau(3)]));
  expect(await fin).toBeUndefined();
  expect(retour).not.toHaveBeenCalled();
});

it("peut créer un workflow avant la première lecture", async () => {
  const { suivi, appel, retour, fermer } = session();
  expect(suivi.echec()).toBe(false);
  appel.mockResolvedValueOnce(Response.json([tableau(4)]));
  await suivi.agir(6, { action: "creer", nom: "Ventes" }, "workflowCreated");
  flush();
  expect(retour).toHaveBeenCalledWith({ avis: "workflowCreated" });
  expect(suivi.index().get("6:un")?.[0].etape.id).toBe(4);
  fermer();
});

it.each([true, false])(
  "ignore une réponse tardive après retrait du compte, succès %s",
  async (succes) => {
    const { suivi, appel, retour, definir, fermer } = session();
    const ecriture = reponseRetenue();
    appel
      .mockReturnValueOnce(ecriture.promise)
      .mockResolvedValueOnce(Response.json([]));
    const fin = suivi.agir(
      6,
      { action: "classer", etape: 3, fils: ["un"] },
      "workflowAssigned",
    );
    definir([b]);
    flush();
    ecriture.resolve(
      succes ? Response.json([tableau(3)]) : new Response("indisponible"),
    );
    expect(await fin).toBeUndefined();
    flush();
    expect(appel).toHaveBeenCalledTimes(2);
    expect(retour).not.toHaveBeenCalled();
    expect(suivi.echec()).toBe(false);
    fermer();
  },
);
