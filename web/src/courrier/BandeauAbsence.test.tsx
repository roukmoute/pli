import { render, waitFor } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { BandeauAbsence, creerSuiviBoites } from "./BandeauAbsence";

afterEach(() => vi.useRealTimers());
const maintenant = 1_800_000_000;
const alice = {
  id: 1,
  adresse: "alice@recette.test",
  absence: { debut: null, fin: null },
};
const bob = {
  id: 2,
  adresse: "bob@recette.test",
  absence: { debut: maintenant, fin: maintenant + 10 },
};

it("réunit les boîtes actives puis suit la boîte choisie sans relire en revenant d’un fil", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(maintenant * 1000);
  const lire = vi.fn(async () => ({
    gestion: true,
    boites: [alice, bob, { id: 3, adresse: "carol@recette.test" }],
  }));
  const suivi = creerSuiviBoites(lire);
  const toutes = render(() => (
    <BandeauAbsence suivi={suivi} compte={2} toutes />
  ));
  const lien = await toutes.findByRole("link");
  expect(lien.getAttribute("href")).toBe("/absence");
  expect(lien.textContent).toContain("alice@recette.test, bob@recette.test");
  expect(lien.textContent).not.toContain("carol");
  toutes.unmount();
  const seule = render(() => <BandeauAbsence suivi={suivi} compte={2} />);
  expect((await seule.findByRole("link")).textContent).not.toContain("alice");
  expect(lire).toHaveBeenCalledTimes(1);
  lire.mockResolvedValue({ gestion: true, boites: [alice] });
  suivi.relire();
  await waitFor(() => expect(seule.queryByRole("link")).toBeNull());
  suivi.arreter();
});

it("bascule au début inclus puis à la fin exclue de la période, sans nouvelle requête", async () => {
  vi.useFakeTimers();
  vi.setSystemTime((maintenant - 1) * 1000);
  const lire = vi.fn(async () => ({ gestion: true, boites: [bob] }));
  const suivi = creerSuiviBoites(lire);
  suivi.assurer();
  await vi.advanceTimersByTimeAsync(0);
  expect(suivi.actives()).toEqual([]);
  expect(vi.getTimerCount()).toBe(1);
  await vi.advanceTimersToNextTimerAsync();
  expect(Date.now()).toBe(maintenant * 1000);
  expect(suivi.actives()).toEqual([bob]);
  await vi.advanceTimersByTimeAsync(9999);
  expect(suivi.actives()).toEqual([bob]);
  await vi.advanceTimersByTimeAsync(1);
  expect(suivi.actives()).toEqual([]);
  expect(lire).toHaveBeenCalledTimes(1);
  suivi.arreter();
});

it("ignore une lecture tardive après la fermeture de session", async () => {
  const suivi = creerSuiviBoites(async () => ({
    gestion: true,
    boites: [alice],
  }));
  suivi.assurer();
  suivi.arreter();
  await Promise.resolve();
  expect(suivi.actives()).toEqual([]);
});

it("partage les adresses avec le menu et laisse réessayer après une panne", async () => {
  const lire = vi.fn(async () => ({ gestion: true, boites: [alice, bob] }));
  lire.mockRejectedValueOnce(Error("Hors ligne"));
  const suivi = creerSuiviBoites(lire);
  suivi.assurer();
  await waitFor(() => expect(suivi.boites()).toBeNull());
  suivi.relire();
  await waitFor(() => expect(suivi.boites()).toEqual([alice, bob]));
  suivi.assurer();
  expect(lire).toHaveBeenCalledTimes(2);
  suivi.relire();
  flush();
  expect(suivi.boites()).toEqual([alice, bob]);
  suivi.arreter();
});

it("ignore une panne ancienne arrivée après le nouveau relevé", async () => {
  let refuser!: (e: Error) => void;
  const lire = vi.fn(async () => ({ gestion: true, boites: [alice] }));
  lire.mockReturnValueOnce(
    new Promise((_, rejeter) => {
      refuser = rejeter;
    }),
  );
  const suivi = creerSuiviBoites(lire);
  suivi.assurer();
  suivi.relire();
  await waitFor(() => expect(suivi.boites()).toEqual([alice]));
  refuser(Error("Hors ligne"));
  await Promise.resolve();
  flush();
  expect(suivi.boites()).toEqual([alice]);
  suivi.arreter();
});
