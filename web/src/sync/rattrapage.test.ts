import { expect, it, vi } from "vitest";
import { reponseRetenue } from "../../tests/reponse-retenue";
import { ApiError } from "./api";
import type { Changements } from "./evenements";
import { creerRattrapage, delaiReconnexion } from "./rattrapage";

function lot(depuis: number, revision: number): Changements {
  return {
    compte: 1,
    depuis,
    revision,
    revision_tri: 0,
    compteurs: { reception: revision, flux: 0, justificatifs: 0 },
    vues: {},
    totaux: {},
    expediteurs_en_attente: 0,
  };
}
function banc() {
  const compte = {
    depart: vi.fn(async () => 4),
    changements: vi.fn(async (d: number) => lot(d, 9)),
    appliquer: vi.fn(),
    instantane: vi.fn(async () => 22),
    confirmer: vi.fn(),
    horsLigne: vi.fn(),
  };
  return { compte, r: creerRattrapage(compte) };
}

it("rattrape le trou, absorbe le doublon pendant la requête et valide avant le rejeu", async () => {
  const { compte, r } = banc();
  const attendu = reponseRetenue<Changements>();
  compte.changements.mockReturnValueOnce(attendu.promise);
  const premiere = r.recevoir(6),
    suivante = r.recevoir(9);
  expect(premiere).toBe(suivante);
  await vi.waitFor(() => expect(compte.changements).toHaveBeenCalledWith(4));
  expect(compte.confirmer).not.toHaveBeenCalled();
  attendu.resolve(lot(4, 9));
  await premiere;
  await r.recevoir(9);
  await r.recevoir(6);
  expect(compte.changements).toHaveBeenCalledTimes(1);
  expect(compte.appliquer.mock.calls).toEqual([[lot(4, 9)]]);
  expect(compte.confirmer.mock.calls).toEqual([[9]]);
  await r.recevoir();
  expect(compte.changements).toHaveBeenLastCalledWith(9);
  r.fermer();
});

it("retient la révision de l’instantané quand le serveur a purgé le journal", async () => {
  const { compte, r } = banc();
  compte.changements.mockRejectedValueOnce(
    new ApiError(410, "revision_expiree", "Périmée"),
  );
  await r.recevoir(20);
  expect(compte.instantane).toHaveBeenCalledTimes(1);
  expect(compte.confirmer.mock.calls).toEqual([[22]]);
  expect(compte.appliquer).not.toHaveBeenCalled();
  await r.recevoir(21);
  expect(compte.changements).toHaveBeenCalledTimes(1);
  r.fermer();
});

it("retente une coupure avec un délai borné, sans rejouer une commande hors ligne", async () => {
  vi.useFakeTimers();
  try {
    const { compte, r } = banc();
    compte.changements
      .mockRejectedValueOnce(Error("coupée"))
      .mockRejectedValueOnce(Error("coupée"));
    await r.recevoir();
    expect(compte.horsLigne).toHaveBeenLastCalledWith(true);
    await vi.advanceTimersByTimeAsync(499);
    expect(compte.changements).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(compte.changements).toHaveBeenCalledTimes(2);
    expect(compte.confirmer).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(compte.confirmer).toHaveBeenCalledWith(9);
    expect(compte.horsLigne).toHaveBeenLastCalledWith(false);
    expect([0, 1, 5, 6, 50].map(delaiReconnexion)).toEqual([
      500, 1000, 16000, 30000, 30000,
    ]);
    r.fermer();
    await r.recevoir();
    expect(compte.changements).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
  }
});

it("ignore la réponse après fermeture de la session", async () => {
  const { compte, r } = banc();
  const attente = reponseRetenue<Changements>();
  compte.changements.mockReturnValueOnce(attente.promise);
  const termine = r.recevoir();
  await vi.waitFor(() => expect(compte.changements).toHaveBeenCalledOnce());
  r.fermer();
  attente.resolve(lot(4, 12));
  await termine;
  expect(compte.appliquer).not.toHaveBeenCalled();
  expect(compte.confirmer).not.toHaveBeenCalled();
});
