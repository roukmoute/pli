import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "../../tests/fils";
import { reponseRetenue } from "../../tests/reponse-retenue";
import { choisirAppareil, effacerAppareil } from "./cache";
import { suivreVues } from "./evenements";
import { creerCourrier } from "./vues";

const vue = (nom: string, revision: number) => ({
  ...page([], null, revision),
  compte: 3,
  vue: nom,
});
function transport() {
  vi.stubGlobal("EventSource", vi.fn());
  vi.stubGlobal("BroadcastChannel", undefined);
}
afterEach(async () => {
  await effacerAppareil();
  vi.unstubAllGlobals();
});

it("compare les révisions sur disque et applique le lot à la seule fenêtre qui en a besoin", async () => {
  transport();
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("IDBKeyRange", IDBKeyRange);
  const fin = Math.ceil(Date.now() / 1000) + 3600;
  const disque = await choisirAppareil(
    {
      address: "lecture@recette.test",
      account_id: 3,
      expires_at: fin,
      contexte: `1.3.2.${fin}`,
    },
    true,
  );
  if (!disque) throw Error("La boîte de test doit disposer de son cache.");
  disque.ecrire("vue", "reception", vue("reception", 9));
  disque.ecrire("vue", "flux", vue("flux", 7));
  disque.ecrire("vue", "favoris", vue("favoris", 10));
  const retard = reponseRetenue();
  const appel = vi.fn(async (chemin: string) => {
    if (chemin.includes("/changes?depuis=7")) return retard.promise;
    if (chemin.endsWith("/views/reception"))
      return Response.json(vue("reception", 9));
    throw Error(chemin);
  });
  vi.stubGlobal("fetch", appel);
  const courrier = creerCourrier(3, false, disque);
  const fermer = courrier.direct();
  try {
    await vi.waitFor(() =>
      expect(
        appel.mock.calls.some(([p]) => p.includes("/changes?depuis=7")),
      ).toBe(true),
    );
    disque.ecrire("vue", "justificatifs", vue("justificatifs", 5));
    const sauver = vi.spyOn(disque, "ecrire");
    retard.resolve(
      Response.json({
        compte: 3,
        depuis: 7,
        revision: 10,
        revision_tri: 2,
        compteurs: { reception: 3, flux: 1, justificatifs: 0 },
        expediteurs_en_attente: 1,
        totaux: { flux: 1 },
        vues: {},
      }),
    );
    await vi.waitFor(() =>
      expect(disque.prendre("revision", "compte")?.valeur).toBe(10),
    );
    expect(disque.prendre("vue", "justificatifs")).toBeUndefined();
    expect(disque.prendre("vue", "flux")?.valeur).toMatchObject({
      revision: 10,
      total: 1,
    });
    expect(
      sauver.mock.calls.some(([g, id]) => g === "vue" && id === "favoris"),
    ).toBe(false);
  } finally {
    fermer();
  }
});

it.each(["absente", "en retard", "confirmée"])(
  "reprend les commandes seulement après une relecture confirmée, page %s",
  async (issue) => {
    transport();
    const courrier = creerCourrier(3);
    const reception = courrier.obtenirVue("reception");
    const initiale = {
      ...vue("reception", 7),
      couverture: { import_en_cours: true, proportion_indexee: null },
    };
    reception.source.corriger((p) => p, initiale);
    const pageRetenue = reponseRetenue();
    const reprendre = vi.fn(),
      horsLigne = vi.fn();
    const appel = vi.fn(async (chemin: string) => {
      if (chemin.endsWith("/views/reception")) return pageRetenue.promise;
      if (chemin.includes("/changes?depuis=7"))
        return Response.json({
          compte: 3,
          depuis: 7,
          revision: 10,
          revision_tri: 2,
          compteurs: initiale.compteurs,
          expediteurs_en_attente: 0,
          totaux: {},
          vues: {},
        });
      throw Error(chemin);
    });
    vi.stubGlobal("fetch", appel);
    const fermer = suivreVues(
      3,
      new Map([["reception", reception]]),
      () => reception,
      courrier.lectures,
      courrier.tri,
      undefined,
      () => reception,
      reprendre,
      horsLigne,
    );
    try {
      await vi.waitFor(() =>
        expect(
          appel.mock.calls.some(([p]) => p.endsWith("/views/reception")),
        ).toBe(true),
      );
      expect(reprendre).not.toHaveBeenCalled();
      if (issue === "absente") reception.source.invalider();
      pageRetenue.resolve(
        Response.json(vue("reception", issue === "en retard" ? 9 : 10)),
      );
      if (issue === "confirmée") {
        await vi.waitFor(() => expect(reprendre).toHaveBeenCalledOnce());
        expect(horsLigne).toHaveBeenLastCalledWith(false);
      } else {
        await vi.waitFor(() =>
          expect(horsLigne).toHaveBeenLastCalledWith(true),
        );
        expect(reprendre).not.toHaveBeenCalled();
      }
    } finally {
      fermer();
    }
  },
);

it.each(["initiale", "ouverte", "fermée"] as const)(
  "reprend la bonne vue après une purge, navigation %s",
  async (navigation) => {
    transport();
    const courrier = creerCourrier(3);
    const reception = courrier.obtenirVue("reception");
    const flux = courrier.obtenirVue("flux");
    const favoris = courrier.obtenirVue("favoris");
    for (const [nom, entree] of [
      ["reception", reception],
      ["flux", flux],
      ["favoris", favoris],
    ] as const)
      entree.source.corriger((p) => p, vue(nom, 3));
    if (navigation !== "initiale") {
      const quitterFavoris = courrier.afficherVue(favoris);
      const quitterFlux = courrier.afficherVue(flux);
      quitterFavoris();
      if (navigation === "fermée") quitterFlux();
    }
    const fluxOuvert = navigation === "ouverte";
    const appel = vi.fn(async (chemin: string) => {
      if (chemin.includes("/changes?"))
        return Response.json(
          { code: "revision_expiree", message: "Périmée" },
          { status: 410 },
        );
      if (chemin.endsWith("/views/flux")) return Response.json(vue("flux", 60));
      if (chemin.endsWith("/views/reception"))
        return Response.json(vue("reception", 60));
      throw Error(chemin);
    });
    vi.stubGlobal("fetch", appel);
    const fermer = courrier.direct();
    try {
      await vi.waitFor(() =>
        expect((fluxOuvert ? flux : reception).source.valeur()?.revision).toBe(
          60,
        ),
      );
      expect((fluxOuvert ? reception : flux).source.valeur()).toBeUndefined();
      expect(favoris.source.valeur()).toBeUndefined();
      expect(courrier.horsLigne()).toBe(false);
      expect(
        appel.mock.calls.filter(([p]) => p.includes("/changes?")),
      ).toHaveLength(1);
    } finally {
      fermer();
    }
  },
);
